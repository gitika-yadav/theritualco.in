-- Cancelling an order before it ships (admin orders page).
--   * orders.cancelled_at / cancel_reason record when and why;
--   * a cancelled order gives back any coins spent on it, like rto/returned
--     (wallet_sync_order treats 'cancelled' as "came back").

alter table public.orders
  add column if not exists cancelled_at timestamptz,
  add column if not exists cancel_reason text;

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
  v_back   := o.status in ('rto', 'returned', 'cancelled');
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

revoke all on function public.wallet_sync_order(uuid) from public, anon, authenticated;
grant execute on function public.wallet_sync_order(uuid) to service_role;
