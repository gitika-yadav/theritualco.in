-- Planning pages: stock change log, receivable follow-ups, cash runway settings.

-- ── 1. Stock change log ─────────────────────────────────────────────────────
-- Every change to inventory.stock / damaged is recorded by a trigger, whoever made it
-- (checkout, cancellations, the Supabase table editor, the admin adjust form).
-- Orders move `sold` in the same update, which is how the trigger tells them apart.
create table if not exists stock_log (
    id          bigserial primary key,
    at          timestamptz not null default now(),
    sku         text,
    product_id  text not null,
    color       text,
    field       text not null,            -- 'stock' or 'damaged'
    old_value   integer,
    new_value   integer,
    delta       integer not null,
    source      text not null,            -- 'order', 'order_back', 'manual', 'adjust', 'new_sku'
    reason      text,
    actor       text
);
create index if not exists stock_log_at_idx on stock_log (at desc);
create index if not exists stock_log_sku_idx on stock_log (product_id, color, at desc);
alter table stock_log enable row level security;  -- service key only

create or replace function log_inventory_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare
    v_reason text := nullif(current_setting('app.stock_reason', true), '');
    v_actor  text := nullif(current_setting('app.stock_actor', true), '');
    v_source text;
begin
    if tg_op = 'INSERT' then
        if coalesce(new.stock, 0) <> 0 then
            insert into stock_log (sku, product_id, color, field, old_value, new_value, delta, source, reason, actor)
            values (new.sku, new.product_id, new.color, 'stock', 0, new.stock, new.stock, 'new_sku', v_reason, v_actor);
        end if;
        return new;
    end if;

    v_source := case
        when v_reason is not null then 'adjust'
        when coalesce(new.sold, 0) > coalesce(old.sold, 0) then 'order'
        when coalesce(new.sold, 0) < coalesce(old.sold, 0) then 'order_back'
        else 'manual' end;

    if new.stock is distinct from old.stock then
        insert into stock_log (sku, product_id, color, field, old_value, new_value, delta, source, reason, actor)
        values (new.sku, new.product_id, new.color, 'stock', old.stock, new.stock,
                coalesce(new.stock, 0) - coalesce(old.stock, 0), v_source, v_reason, v_actor);
    end if;
    if new.damaged is distinct from old.damaged then
        insert into stock_log (sku, product_id, color, field, old_value, new_value, delta, source, reason, actor)
        values (new.sku, new.product_id, new.color, 'damaged', old.damaged, new.damaged,
                coalesce(new.damaged, 0) - coalesce(old.damaged, 0), case when v_source = 'adjust' then 'adjust' else 'manual' end, v_reason, v_actor);
    end if;
    return new;
end $$;

drop trigger if exists inventory_stock_log on inventory;
create trigger inventory_stock_log after insert or update of stock, damaged on inventory
    for each row execute function log_inventory_change();

-- Admin "adjust stock" form: change by a delta, or set a counted number, with a reason.
create or replace function adjust_stock(p_sku text, p_mode text, p_qty integer, p_reason text, p_actor text, p_field text default 'stock')
returns integer language plpgsql security definer set search_path = public as $$
declare v_new integer;
begin
    if coalesce(trim(p_reason), '') = '' then raise exception 'A reason is required'; end if;
    if p_field not in ('stock', 'damaged') then raise exception 'Unknown field'; end if;
    perform set_config('app.stock_reason', trim(p_reason), true);
    perform set_config('app.stock_actor', coalesce(p_actor, ''), true);
    if p_field = 'stock' then
        update inventory set stock = greatest(0, case when p_mode = 'set' then p_qty else stock + p_qty end)
         where sku = p_sku returning stock into v_new;
    else
        update inventory set damaged = greatest(0, case when p_mode = 'set' then p_qty else coalesce(damaged, 0) + p_qty end)
         where sku = p_sku returning damaged into v_new;
    end if;
    if not found then raise exception 'No SKU %', p_sku; end if;
    perform set_config('app.stock_reason', '', true);
    perform set_config('app.stock_actor', '', true);
    return v_new;
end $$;
revoke all on function adjust_stock(text, text, integer, text, text, text) from public, anon, authenticated;
grant execute on function adjust_stock(text, text, integer, text, text, text) to service_role;

-- ── 2. Receivable follow-ups (money owed page) ──────────────────────────────
create table if not exists receivable_notes (
    order_id        uuid primary key references orders(id) on delete cascade,
    expected_on     date,
    note            text,
    last_reminded_at timestamptz,
    updated_at      timestamptz not null default now()
);
alter table receivable_notes enable row level security;

-- ── 3. Cash runway settings (one row) ───────────────────────────────────────
create table if not exists finance_settings (
    id          integer primary key default 1 check (id = 1),
    settings    jsonb not null default '{}'::jsonb,
    updated_at  timestamptz not null default now()
);
alter table finance_settings enable row level security;
insert into finance_settings (id, settings) values (1, '{
    "bank_balance": null, "balance_as_of": null,
    "fixed_per_month": 64500, "meta_per_day": 2000,
    "sales_growth_pct": 0, "cushion": 50000,
    "one_offs": []
}'::jsonb) on conflict (id) do nothing;
