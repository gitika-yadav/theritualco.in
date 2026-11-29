-- Coins wallet: customers earn 2% of what they paid (in whole rupees) once an
-- order is delivered, and can spend coins on later orders for 60 days.
--
-- All money moves happen inside these functions. A trigger on orders keeps the
-- wallet in step with the order status, wherever the status is changed from
-- (admin, Delhivery sync, verify-payment):
--   * an order that is placed / paid / shipped / delivered has its coin
--     redemption applied (coins taken from the customer's balance);
--   * an order in rto / returned gets its redeemed coins back;
--   * coins are earned only while an order is delivered, so an order that is
--     un-delivered or returned loses the coins it earned.
-- Only the service role can call these functions.

alter table public.orders
  add column if not exists wallet_redeemed_paise integer not null default 0,
  add column if not exists wallet_earn_base_paise integer not null default 0,
  add column if not exists wallet_earned_paise integer not null default 0,
  add column if not exists wallet_redemption_id uuid,
  add column if not exists wallet_earned_at timestamptz,
  add column if not exists wallet_credit_emailed_at timestamptz;

create table if not exists public.wallet_credit_lots (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  amount_paise integer not null check (amount_paise > 0),
  consumed_paise integer not null default 0 check (consumed_paise >= 0 and consumed_paise <= amount_paise),
  source text not null default 'manual' check (source in ('purchase', 'restored', 'manual')),
  source_order_id uuid,
  expires_at timestamptz not null,
  reminded_at timestamptz,
  created_at timestamptz not null default now(),
  unique (source, source_order_id)
);

create table if not exists public.wallet_redemptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  amount_paise integer not null check (amount_paise > 0),
  status text not null default 'reserved' check (status in ('reserved', 'applied', 'released', 'reversed')),
  reference text not null unique default gen_random_uuid()::text,
  order_id uuid,
  created_at timestamptz not null default now(),
  applied_at timestamptz,
  released_at timestamptz
);

-- Anything the wallet could not do in full (e.g. coins already spent when an
-- order is returned). Review from the SQL editor; nothing reads it automatically.
create table if not exists public.wallet_issues (
  id bigint generated always as identity primary key,
  order_id uuid,
  user_id uuid,
  issue text not null,
  shortfall_paise integer not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists wallet_credit_lots_user_expiry_idx on public.wallet_credit_lots (user_id, expires_at);
create index if not exists wallet_credit_lots_reminder_idx on public.wallet_credit_lots (expires_at) where reminded_at is null;
create index if not exists wallet_redemptions_user_status_idx on public.wallet_redemptions (user_id, status);

alter table public.wallet_credit_lots enable row level security;
alter table public.wallet_redemptions enable row level security;
alter table public.wallet_issues enable row level security;

-- ── helpers ───────────────────────────────────────────────────────────────

-- Whole rupees of 2%: ₹1,000 paid → ₹20. Rounds half up.
create or replace function public.wallet_coins_for(p_base_paise integer)
returns integer language sql immutable set search_path = public, pg_temp as $$
  select (round(greatest(coalesce(p_base_paise, 0), 0) / 5000.0) * 100)::integer;
$$;

-- One customer's wallet changes one at a time.
create or replace function public.wallet_lock_user(p_user_id uuid)
returns void language sql set search_path = public, pg_temp as $$
  select pg_advisory_xact_lock(hashtextextended('wallet:' || p_user_id::text, 0));
$$;

create or replace function public.wallet_release_expired()
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.wallet_redemptions r
     set status = 'released', released_at = now()
   where r.status = 'reserved'
     and (
       (r.order_id is null and r.created_at < now() - interval '2 hours')
       or exists (
         select 1 from public.orders o
          where o.id = r.order_id and o.status = 'pending'
            and o.created_at < now() - interval '24 hours')
     );
end;
$$;

-- Spendable coins: unexpired, unspent, minus what is reserved for checkouts in progress.
create or replace function public.wallet_available(p_user_id uuid)
returns integer language sql stable set search_path = public, pg_temp as $$
  select greatest(
    coalesce((select sum(l.amount_paise - l.consumed_paise) from public.wallet_credit_lots l
               where l.user_id = p_user_id and l.expires_at > now()), 0)
    - coalesce((select sum(r.amount_paise) from public.wallet_redemptions r
                 where r.user_id = p_user_id and r.status = 'reserved'), 0),
    0)::integer;
$$;

-- Take coins from lots still valid at p_valid_at, soonest-expiring first.
-- p_prefer_source/p_prefer_order: a lot to take from before any other.
-- Returns what could NOT be taken (0 when fully covered).
create or replace function public.wallet_consume(
  p_user_id uuid, p_amount_paise integer, p_valid_at timestamptz,
  p_prefer_source text default null, p_prefer_order uuid default null)
returns integer language plpgsql set search_path = public, pg_temp as $$
declare
  v_left integer := greatest(coalesce(p_amount_paise, 0), 0);
  v_use integer;
  lot record;
begin
  for lot in
    select l.id, l.amount_paise - l.consumed_paise as remaining
      from public.wallet_credit_lots l
     where l.user_id = p_user_id
       and l.amount_paise > l.consumed_paise
       and (l.expires_at > p_valid_at
            or (l.source = p_prefer_source and l.source_order_id = p_prefer_order))
     order by (l.source = p_prefer_source and l.source_order_id = p_prefer_order) desc nulls last,
              l.expires_at, l.id
     for update
  loop
    exit when v_left <= 0;
    v_use := least(v_left, lot.remaining);
    update public.wallet_credit_lots set consumed_paise = consumed_paise + v_use where id = lot.id;
    v_left := v_left - v_use;
  end loop;
  return v_left;
end;
$$;

-- Add coins to a lot (creates it, or tops it up and renews its expiry).
create or replace function public.wallet_add_lot(
  p_user_id uuid, p_amount_paise integer, p_source text, p_order_id uuid, p_expires_at timestamptz)
returns void language plpgsql set search_path = public, pg_temp as $$
begin
  if coalesce(p_amount_paise, 0) <= 0 then return; end if;
  insert into public.wallet_credit_lots (user_id, amount_paise, source, source_order_id, expires_at)
  values (p_user_id, p_amount_paise, p_source, p_order_id, p_expires_at)
  on conflict (source, source_order_id) do update
     set amount_paise = public.wallet_credit_lots.amount_paise + excluded.amount_paise,
         expires_at   = greatest(public.wallet_credit_lots.expires_at, excluded.expires_at),
         reminded_at  = null;
end;
$$;

create or replace function public.wallet_log(p_order_id uuid, p_user_id uuid, p_issue text, p_shortfall integer default 0)
returns void language sql set search_path = public, pg_temp as $$
  insert into public.wallet_issues (order_id, user_id, issue, shortfall_paise)
  values (p_order_id, p_user_id, p_issue, coalesce(p_shortfall, 0));
$$;

-- ── called from Netlify functions ─────────────────────────────────────────

create or replace function public.wallet_summary(p_user_id uuid)
returns table (available_paise integer, expiring_soon_paise integer, expiring_soon_at timestamptz)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_available integer;
  v_soon integer;
  v_soon_at timestamptz;
begin
  perform public.wallet_release_expired();
  v_available := public.wallet_available(p_user_id);

  select coalesce(sum(l.amount_paise - l.consumed_paise), 0)::integer, min(l.expires_at)
    into v_soon, v_soon_at
    from public.wallet_credit_lots l
   where l.user_id = p_user_id
     and l.amount_paise > l.consumed_paise
     and l.expires_at > now()
     and l.expires_at <= now() + interval '7 days';

  return query select v_available, least(v_soon, v_available), case when least(v_soon, v_available) > 0 then v_soon_at end;
end;
$$;

-- Reserve up to p_amount_paise for a checkout. The reference is always new,
-- so a request can never reuse an earlier redemption.
create or replace function public.wallet_redeem(p_user_id uuid, p_amount_paise integer)
returns table (redemption_id uuid, redeemed_paise integer)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_amount integer;
  v_id uuid;
begin
  perform public.wallet_release_expired();
  perform public.wallet_lock_user(p_user_id);

  v_amount := least(greatest(coalesce(p_amount_paise, 0), 0), public.wallet_available(p_user_id));
  if v_amount <= 0 then
    return query select null::uuid, 0;
    return;
  end if;

  insert into public.wallet_redemptions (user_id, amount_paise)
  values (p_user_id, v_amount)
  returning public.wallet_redemptions.id into v_id;

  return query select v_id, v_amount;
end;
$$;

-- Give back a reservation whose order was never saved.
create or replace function public.wallet_release(p_redemption_id uuid)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.wallet_redemptions
     set status = 'released', released_at = now()
   where id = p_redemption_id and status = 'reserved' and order_id is null;
  return found;
end;
$$;

-- ── keeps one order's coins in step with its status ──────────────────────

create or replace function public.wallet_sync_order(p_order_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  o public.orders%rowtype;
  r public.wallet_redemptions%rowtype;
  v_active boolean;
  v_back boolean;
  v_earns boolean;
  v_coins integer;
  v_short integer;
begin
  select * into o from public.orders where id = p_order_id;
  if not found then return; end if;

  v_active := o.status in ('paid', 'cod_unpaid', 'gifted', 'shipped', 'delivered');
  v_back   := o.status in ('rto', 'returned');
  v_earns  := o.status = 'delivered' and o.user_id is not null
              and coalesce(o.channel, 'retail') = 'retail';

  -- Redeemed coins
  if o.wallet_redemption_id is not null then
    select * into r from public.wallet_redemptions where id = o.wallet_redemption_id for update;
    if not found then
      perform public.wallet_log(o.id, o.user_id, 'redemption missing', o.wallet_redeemed_paise);
    elsif r.user_id is distinct from o.user_id then
      perform public.wallet_log(o.id, o.user_id, 'redemption belongs to another customer', 0);
    elsif r.order_id is not null and r.order_id <> o.id then
      perform public.wallet_log(o.id, o.user_id, 'redemption already used by another order', 0);
    else
      perform public.wallet_lock_user(r.user_id);
      if r.order_id is null then
        update public.wallet_redemptions set order_id = o.id where id = r.id;
      end if;

      if v_active and r.status = 'reserved' then
        -- Coins that were valid when the customer reserved them.
        v_short := public.wallet_consume(r.user_id, r.amount_paise, r.created_at);
        update public.wallet_redemptions set status = 'applied', applied_at = now() where id = r.id;
        if v_short > 0 then perform public.wallet_log(o.id, r.user_id, 'not enough coins to apply', v_short); end if;

      elsif v_active and r.status = 'released' then
        -- Paid after the reservation lapsed: take the coins now if they are still there.
        if public.wallet_available(r.user_id) >= r.amount_paise then
          perform public.wallet_consume(r.user_id, r.amount_paise, now());
          update public.wallet_redemptions set status = 'applied', applied_at = now(), released_at = null where id = r.id;
        else
          perform public.wallet_log(o.id, r.user_id, 'paid after coin reservation lapsed; coins no longer available', r.amount_paise);
        end if;

      elsif v_active and r.status = 'reversed' then
        -- Back from rto/returned: take back the coins we returned.
        v_short := public.wallet_consume(r.user_id, r.amount_paise, now(), 'restored', o.id);
        update public.wallet_redemptions set status = 'applied', released_at = null where id = r.id;
        if v_short > 0 then perform public.wallet_log(o.id, r.user_id, 'returned coins already spent when order came back', v_short); end if;

      elsif v_back and r.status = 'applied' then
        perform public.wallet_add_lot(r.user_id, r.amount_paise, 'restored', o.id, now() + interval '60 days');
        update public.wallet_redemptions set status = 'reversed', released_at = now() where id = r.id;

      elsif v_back and r.status = 'reserved' then
        update public.wallet_redemptions set status = 'released', released_at = now() where id = r.id;
      end if;
    end if;
  end if;

  -- Earned coins: held only while the order is delivered.
  if v_earns and o.wallet_earned_at is null then
    perform public.wallet_lock_user(o.user_id);
    v_coins := public.wallet_coins_for(o.wallet_earn_base_paise);
    perform public.wallet_add_lot(o.user_id, v_coins, 'purchase', o.id, now() + interval '60 days');
    update public.orders set wallet_earned_paise = v_coins, wallet_earned_at = now() where id = o.id;

  elsif not v_earns and o.wallet_earned_at is not null then
    if o.user_id is not null and o.wallet_earned_paise > 0 then
      perform public.wallet_lock_user(o.user_id);
      v_short := public.wallet_consume(o.user_id, o.wallet_earned_paise, now(), 'purchase', o.id);
      if v_short > 0 then perform public.wallet_log(o.id, o.user_id, 'earned coins already spent when order was undone/returned', v_short); end if;
    end if;
    update public.orders set wallet_earned_paise = 0, wallet_earned_at = null where id = o.id;
  end if;
end;
$$;

create or replace function public.wallet_orders_trigger()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.wallet_redemption_id is null and new.wallet_earned_at is null and new.user_id is null then
    return null;
  end if;
  begin
    perform public.wallet_sync_order(new.id);
  exception when others then
    -- Never block an order update because of the wallet; record it instead.
    insert into public.wallet_issues (order_id, user_id, issue)
    values (new.id, new.user_id, 'sync failed: ' || sqlerrm);
  end;
  return null;
end;
$$;

drop trigger if exists wallet_orders_sync on public.orders;
create trigger wallet_orders_sync
  after insert or update of status on public.orders
  for each row execute function public.wallet_orders_trigger();

-- ── permissions: service role only ───────────────────────────────────────
do $$
declare f text;
begin
  foreach f in array array[
    'wallet_coins_for(integer)', 'wallet_lock_user(uuid)', 'wallet_release_expired()',
    'wallet_available(uuid)', 'wallet_consume(uuid,integer,timestamptz,text,uuid)',
    'wallet_add_lot(uuid,integer,text,uuid,timestamptz)', 'wallet_log(uuid,uuid,text,integer)',
    'wallet_summary(uuid)', 'wallet_redeem(uuid,integer)', 'wallet_release(uuid)',
    'wallet_sync_order(uuid)', 'wallet_orders_trigger()']
  loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end;
$$;
