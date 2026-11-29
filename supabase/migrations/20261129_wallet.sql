alter table public.orders
  add column if not exists wallet_redeemed_paise integer not null default 0,
  add column if not exists wallet_earned_paise integer not null default 0,
  add column if not exists wallet_earn_base_paise integer not null default 0,
  add column if not exists wallet_redemption_id uuid,
  add column if not exists wallet_earned_at timestamptz;

create table if not exists public.wallet_credit_lots (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  amount_paise integer not null check (amount_paise > 0),
  consumed_paise integer not null default 0 check (consumed_paise >= 0 and consumed_paise <= amount_paise),
  source text not null default 'manual',
  source_order_id uuid,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (source, source_order_id)
);

create table if not exists public.wallet_redemptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  amount_paise integer not null check (amount_paise > 0),
  status text not null default 'reserved' check (status in ('reserved', 'applied', 'released', 'reversed')),
  reference text not null unique,
  order_id uuid,
  created_at timestamptz not null default now(),
  applied_at timestamptz,
  released_at timestamptz
);

create index if not exists wallet_credit_lots_user_expiry_idx
  on public.wallet_credit_lots (user_id, expires_at);
create index if not exists wallet_redemptions_user_status_idx
  on public.wallet_redemptions (user_id, status);

alter table public.wallet_credit_lots enable row level security;
alter table public.wallet_redemptions enable row level security;

create or replace function public.wallet_release_expired()
returns void language plpgsql security definer as $$
begin
  update public.wallet_redemptions r
     set status = 'released',
         released_at = now()
   where r.status = 'reserved'
     and (
       (r.order_id is null and r.created_at < now() - interval '2 hours')
       or exists (
         select 1
           from public.orders o
          where o.id = r.order_id
            and o.status = 'pending'
            and o.created_at < now() - interval '24 hours'
       )
     );
end;
$$;

create or replace function public.wallet_attach(p_redemption_id uuid, p_order_id uuid)
returns boolean language plpgsql security definer as $$
begin
  update public.wallet_redemptions
     set order_id = p_order_id
   where id = p_redemption_id
     and status = 'reserved';
  return found;
end;
$$;

create or replace function public.wallet_summary(p_user_id uuid)
returns table (total_paise integer, available_paise integer, expiring_soon_paise integer, expiring_soon_at timestamptz)
language plpgsql security definer as $$
declare
  v_total integer;
  v_reserved integer;
  v_soon integer;
  v_soon_at timestamptz;
begin
  perform public.wallet_release_expired();

  select coalesce(sum(amount_paise - consumed_paise), 0)::integer,
         coalesce(sum(amount_paise - consumed_paise) filter (where expires_at <= now() + interval '7 days'), 0)::integer,
         min(expires_at) filter (where expires_at > now() and expires_at <= now() + interval '7 days' and amount_paise > consumed_paise)
    into v_total, v_soon, v_soon_at
    from public.wallet_credit_lots
   where user_id = p_user_id
     and expires_at > now();

  select coalesce(sum(amount_paise), 0)::integer
    into v_reserved
    from public.wallet_redemptions
   where user_id = p_user_id
     and status = 'reserved';

  v_total := greatest(v_total - v_reserved, 0);
  v_soon := least(v_soon, v_total);

  return query select v_total, v_total, v_soon, v_soon_at;
end;
$$;

create or replace function public.wallet_redeem(p_user_id uuid, p_amount_paise integer, p_reference text)
returns table (id uuid, amount_paise integer)
language plpgsql security definer as $$
declare
  v_available integer;
  v_amount integer;
  v_id uuid;
begin
  perform public.wallet_release_expired();

  select id, amount_paise
    into v_id, v_amount
    from public.wallet_redemptions
   where reference = p_reference;

  if found then
    return query select v_id, v_amount;
    return;
  end if;

  perform 1 from public.wallet_credit_lots
   where user_id = p_user_id
     and expires_at > now()
     and amount_paise > consumed_paise
     for update;

  perform 1 from public.wallet_redemptions
   where user_id = p_user_id
     and status = 'reserved'
     for update;

  select greatest(
    coalesce((
      select sum(amount_paise - consumed_paise)
        from public.wallet_credit_lots
       where user_id = p_user_id
         and expires_at > now()
    ), 0)
    -
    coalesce((
      select sum(amount_paise)
        from public.wallet_redemptions
       where user_id = p_user_id
         and status = 'reserved'
    ), 0),
    0
  )::integer into v_available;

  v_amount := least(greatest(coalesce(p_amount_paise, 0), 0), v_available);

  if v_amount <= 0 then
    return query select null::uuid, 0;
    return;
  end if;

  insert into public.wallet_redemptions (user_id, amount_paise, reference)
  values (p_user_id, v_amount, p_reference)
  returning public.wallet_redemptions.id into v_id;

  return query select v_id, v_amount;
end;
$$;

create or replace function public.wallet_release(p_redemption_id uuid)
returns boolean language plpgsql security definer as $$
begin
  update public.wallet_redemptions
     set status = 'released',
         released_at = now()
   where id = p_redemption_id
     and status = 'reserved';
  return found;
end;
$$;

create or replace function public.wallet_finalize(p_redemption_id uuid, p_order_id uuid)
returns boolean language plpgsql security definer as $$
declare
  r public.wallet_redemptions%rowtype;
  v_remaining integer;
  v_use integer;
begin
  select * into r
    from public.wallet_redemptions
   where id = p_redemption_id
   for update;

  if not found or r.status in ('released', 'reversed') then
    return false;
  end if;

  if r.status = 'applied' then
    update public.wallet_redemptions
       set order_id = coalesce(order_id, p_order_id),
           applied_at = coalesce(applied_at, now())
     where id = p_redemption_id;
    return true;
  end if;

  update public.wallet_redemptions
     set status = 'applied',
         order_id = p_order_id,
         applied_at = now()
   where id = p_redemption_id;

  v_remaining := r.amount_paise;

  for lot in
    select id, amount_paise - consumed_paise as available
      from public.wallet_credit_lots
     where user_id = r.user_id
       and amount_paise > consumed_paise
     order by expires_at, id
     for update
  loop
    v_use := least(v_remaining, lot.available);
    update public.wallet_credit_lots
       set consumed_paise = consumed_paise + v_use
     where id = lot.id;
    v_remaining := v_remaining - v_use;
    exit when v_remaining <= 0;
  end loop;

  return true;
end;
$$;

create or replace function public.wallet_credit(
  p_user_id uuid,
  p_amount_paise integer,
  p_expires_at timestamptz default null,
  p_source text default 'manual',
  p_source_order_id uuid default null
)
returns boolean language plpgsql security definer as $$
declare
  v_expires_at timestamptz;
begin
  if coalesce(p_amount_paise, 0) <= 0 then
    return true;
  end if;

  v_expires_at := coalesce(p_expires_at, now() + interval '60 days');

  insert into public.wallet_credit_lots (user_id, amount_paise, expires_at, source, source_order_id)
  values (p_user_id, p_amount_paise, v_expires_at, p_source, p_source_order_id)
  on conflict (source, source_order_id) do nothing;

  return found;
end;
$$;

create or replace function public.wallet_revoke(p_user_id uuid, p_amount_paise integer, p_source_order_id uuid)
returns boolean language plpgsql security definer as $$
declare
  v_remaining integer;
  v_use integer;
  lot record;
begin
  if coalesce(p_amount_paise, 0) <= 0 then
    return true;
  end if;

  v_remaining := p_amount_paise;

  for lot in
    select id, amount_paise - consumed_paise as available
      from public.wallet_credit_lots
     where user_id = p_user_id
       and source = 'purchase'
       and source_order_id = p_source_order_id
       and amount_paise > consumed_paise
     order by expires_at desc, id
     for update
  loop
    v_use := least(v_remaining, lot.available);
    update public.wallet_credit_lots
       set consumed_paise = consumed_paise + v_use
     where id = lot.id;
    v_remaining := v_remaining - v_use;
    exit when v_remaining <= 0;
  end loop;

  if v_remaining > 0 then
    for lot in
      select id, amount_paise - consumed_paise as available
        from public.wallet_credit_lots
       where user_id = p_user_id
         and expires_at > now()
         and amount_paise > consumed_paise
       order by expires_at desc, id
       for update
    loop
      v_use := least(v_remaining, lot.available);
      update public.wallet_credit_lots
         set consumed_paise = consumed_paise + v_use
       where id = lot.id;
      v_remaining := v_remaining - v_use;
      exit when v_remaining <= 0;
    end loop;
  end if;

  return v_remaining = 0;
end;
$$;

create or replace function public.wallet_restore(p_redemption_id uuid)
returns integer language plpgsql security definer as $$
declare
  r public.wallet_redemptions%rowtype;
begin
  select * into r
    from public.wallet_redemptions
   where id = p_redemption_id
   for update;

  if not found or r.status in ('released', 'reversed') then
    return 0;
  end if;

  if r.status = 'reserved' then
    update public.wallet_redemptions
       set status = 'released',
           released_at = now()
     where id = p_redemption_id;
    return r.amount_paise;
  end if;

  update public.wallet_redemptions
     set status = 'reversed',
         released_at = now()
   where id = p_redemption_id;

  insert into public.wallet_credit_lots (user_id, amount_paise, expires_at, source, source_order_id)
  values (r.user_id, r.amount_paise, now() + interval '60 days', 'restored', r.order_id)
  on conflict (source, source_order_id) do nothing;

  return r.amount_paise;
end;
$$;

create or replace function public.wallet_unrestore(p_redemption_id uuid)
returns boolean language plpgsql security definer as $$
declare
  r public.wallet_redemptions%rowtype;
  v_remaining integer;
  v_use integer;
  lot record;
begin
  select * into r
    from public.wallet_redemptions
   where id = p_redemption_id
   for update;

  if not found or r.status <> 'reversed' then
    return false;
  end if;

  v_remaining := r.amount_paise;

  for lot in
    select id, amount_paise - consumed_paise as available
      from public.wallet_credit_lots
     where user_id = r.user_id
       and source = 'restored'
       and source_order_id = r.order_id
       and amount_paise > consumed_paise
     order by expires_at, id
     for update
  loop
    v_use := least(v_remaining, lot.available);
    update public.wallet_credit_lots
       set consumed_paise = consumed_paise + v_use
     where id = lot.id;
    v_remaining := v_remaining - v_use;
    exit when v_remaining <= 0;
  end loop;

  if v_remaining = 0 then
    update public.wallet_redemptions
       set status = 'applied',
           released_at = null
     where id = p_redemption_id;
  end if;

  return v_remaining = 0;
end;
$$;

revoke all on function public.wallet_release_expired() from public, anon, authenticated;
revoke all on function public.wallet_summary(uuid) from public, anon, authenticated;
revoke all on function public.wallet_redeem(uuid, integer, text) from public, anon, authenticated;
revoke all on function public.wallet_attach(uuid, uuid) from public, anon, authenticated;
revoke all on function public.wallet_release(uuid) from public, anon, authenticated;
revoke all on function public.wallet_finalize(uuid, uuid) from public, anon, authenticated;
revoke all on function public.wallet_credit(uuid, integer, timestamptz, text, uuid) from public, anon, authenticated;
revoke all on function public.wallet_revoke(uuid, integer, uuid) from public, anon, authenticated;
revoke all on function public.wallet_restore(uuid) from public, anon, authenticated;
revoke all on function public.wallet_unrestore(uuid) from public, anon, authenticated;

grant execute on function public.wallet_release_expired() to service_role;
grant execute on function public.wallet_summary(uuid) to service_role;
grant execute on function public.wallet_redeem(uuid, integer, text) to service_role;
grant execute on function public.wallet_attach(uuid, uuid) to service_role;
grant execute on function public.wallet_release(uuid) to service_role;
grant execute on function public.wallet_finalize(uuid, uuid) to service_role;
grant execute on function public.wallet_credit(uuid, integer, timestamptz, text, uuid) to service_role;
grant execute on function public.wallet_revoke(uuid, integer, uuid) to service_role;
grant execute on function public.wallet_restore(uuid) to service_role;
grant execute on function public.wallet_unrestore(uuid) to service_role;
