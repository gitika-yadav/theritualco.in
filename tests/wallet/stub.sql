-- Minimal stand-ins for the Supabase objects the wallet migration depends on.
create extension if not exists pgcrypto;
create schema if not exists auth;
create table if not exists auth.users (id uuid primary key);
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;
create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid, guest_name text, guest_email text, guest_phone text,
  amount_paise integer, razorpay_order_id text, razorpay_payment_id text, razorpay_signature text,
  shipping_address text, status text, created_at timestamptz default now(), updated_at timestamptz default now(),
  tracking_number text, courier text, shipped_at timestamptz, discount_code text, discount_amount numeric,
  payment_method text, items jsonb, channel text, delivery_status text, delivery_checked_at timestamptz,
  delivered_at timestamptz, review_requested_at timestamptz, is_gift boolean, gift_recipient text,
  gift_recipient_phone text, gift_message text, rto_at timestamptz, returned_at timestamptz,
  restocked_at timestamptz, shipment_boxes jsonb, gift_token text, ga_client_id text, ga_session_id text,
  ga_skip boolean, ga_purchase_sent_at timestamptz, ga_refund_sent_at timestamptz, amount_paid_paise integer
);
create table if not exists public.inventory (
  id serial primary key, product_id text, product_name text, stock integer, sold integer default 0,
  early_bird_limit integer default 0, price_paise integer, early_bird_price_paise integer,
  active boolean default true, color text, sku text
);
create table if not exists public.discount_codes (
  id uuid primary key default gen_random_uuid(), code text, type text, value numeric, description text,
  min_order_amount numeric, max_discount numeric, usage_limit integer, used_count integer default 0,
  first_order_only boolean, expires_at timestamptz, active boolean default true, created_at timestamptz default now()
);
create or replace function public.increment_sold(p_product_id text, p_color text, p_qty integer default 1)
returns boolean language plpgsql as $$
begin
  update public.inventory set sold = sold + p_qty, stock = stock - p_qty
   where product_id = p_product_id and color = p_color and stock >= p_qty;
  return found;
end $$;
-- production has an updated_at trigger on orders; mirror it
create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists orders_touch on public.orders;
create trigger orders_touch before update on public.orders for each row execute function public.touch_updated_at();
create or replace function public.restock_item(p_product_id text, p_color text, p_qty integer)
returns void language sql as $$ update public.inventory set stock = stock + p_qty, sold = sold - p_qty where product_id = p_product_id and color = p_color $$;
create or replace function public.unrestock_item(p_product_id text, p_color text, p_qty integer)
returns void language sql as $$ update public.inventory set stock = stock - p_qty, sold = sold + p_qty where product_id = p_product_id and color = p_color $$;
create table if not exists public.event_inventory (
  id uuid primary key default gen_random_uuid(), event_name text, product_id text, product_name text, color text,
  qty_leased integer, qty_returned integer default 0, qty_damaged integer default 0, qty_missing integer default 0,
  status text default 'out', date_out date, date_returned date, return_note text
);
