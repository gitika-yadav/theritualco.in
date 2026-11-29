-- Wallet tests. Run with tests/wallet/run.sh (needs a local PostgreSQL 15+).
\set ON_ERROR_STOP 1
\pset tuples_only on
\pset format unaligned

create or replace function pg_temp.eq(label text, got anyelement, want anyelement) returns void language plpgsql as $$
begin
  if got is distinct from want then
    raise exception 'FAIL %: got %, want %', label, got, want;
  end if;
  raise notice 'ok  %', label;
end $$;

create or replace function pg_temp.fresh() returns void language plpgsql as $$
begin
  delete from public.wallet_issues; delete from public.wallet_redemptions;
  delete from public.wallet_credit_lots; delete from public.orders; delete from auth.users;
  insert into auth.users values ('00000000-0000-0000-0000-0000000000a1'), ('00000000-0000-0000-0000-0000000000b2');
end $$;

create or replace function pg_temp.lot(u uuid, paise int, days int) returns void language sql as $$
  insert into public.wallet_credit_lots (user_id, amount_paise, source, expires_at)
  values (u, paise, 'manual', now() + make_interval(days => days));
$$;

create or replace function pg_temp.redeem(u uuid, paise int) returns uuid language sql as $$
  select redemption_id from public.wallet_redeem(u, paise);
$$;

create or replace function pg_temp.place(u uuid, red uuid, st text, base int default 100000, ch text default null) returns uuid language plpgsql as $$
declare v uuid;
begin
  insert into public.orders (user_id, status, channel, wallet_redemption_id, wallet_redeemed_paise, wallet_earn_base_paise)
  values (u, st, ch, red, coalesce((select amount_paise from public.wallet_redemptions where id = red), 0), base)
  returning id into v;
  return v;
end $$;

create or replace function pg_temp.st(o uuid, s text) returns void language sql as $$
  update public.orders set status = s where id = o;
$$;

\set A '''00000000-0000-0000-0000-0000000000a1'''::uuid
\set B '''00000000-0000-0000-0000-0000000000b2'''::uuid

-- 1. earning formula
select pg_temp.eq('2% of ₹1,000 is ₹20', public.wallet_coins_for(100000), 2000);
select pg_temp.eq('₹1,249 rounds to ₹25', public.wallet_coins_for(124900), 2500);
select pg_temp.eq('₹24 earns nothing', public.wallet_coins_for(2400), 0);
select pg_temp.eq('negative/null earns nothing', public.wallet_coins_for(null), 0);

-- 2. reservations are capped and cannot be reused
select pg_temp.fresh(); select pg_temp.lot(:A, 2000, 30);
select pg_temp.eq('redeem caps at balance', (select redeemed_paise from public.wallet_redeem(:A, 5000)), 2000);
select pg_temp.eq('balance held by reservation', public.wallet_available(:A), 0);
select pg_temp.eq('second redeem gets nothing', (select redeemed_paise from public.wallet_redeem(:A, 5000)), 0);
select pg_temp.eq('only one reservation exists', (select count(*)::int from public.wallet_redemptions), 1);

-- 3. placing a COD order applies the coins once
select pg_temp.fresh(); select pg_temp.lot(:A, 2000, 30);
select pg_temp.place(:A, pg_temp.redeem(:A, 2000), 'cod_unpaid') as o1 \gset
select pg_temp.eq('COD redemption applied', (select status from public.wallet_redemptions), 'applied');
select pg_temp.eq('COD redemption linked to order', (select order_id from public.wallet_redemptions), :'o1'::uuid);
select pg_temp.eq('coins taken', (select consumed_paise from public.wallet_credit_lots), 2000);
-- replay: a second order pointing at the same redemption gets nothing
select pg_temp.lot(:A, 2000, 30);
select pg_temp.place(:A, (select id from public.wallet_redemptions limit 1), 'cod_unpaid') as o2 \gset
select pg_temp.eq('replayed redemption refused', (select issue from public.wallet_issues), 'redemption already used by another order');
select pg_temp.eq('replay took no coins', public.wallet_available(:A), 2000);
-- re-saving the same status does nothing twice
select pg_temp.st(:'o1', 'cod_unpaid');
select pg_temp.eq('re-saving status takes no more coins', public.wallet_available(:A), 2000);

-- 4. expired coins are never used
select pg_temp.fresh();
insert into public.wallet_credit_lots (user_id, amount_paise, source, expires_at) values (:A, 2000, 'manual', now() - interval '1 day');
select pg_temp.lot(:A, 2000, 30);
select pg_temp.eq('expired lot not spendable', public.wallet_available(:A), 2000);
select pg_temp.place(:A, pg_temp.redeem(:A, 2000), 'paid');
select pg_temp.eq('valid lot used', (select consumed_paise from public.wallet_credit_lots where expires_at > now()), 2000);
select pg_temp.eq('expired lot untouched', (select consumed_paise from public.wallet_credit_lots where expires_at < now()), 0);
select pg_temp.eq('nothing left to spend', public.wallet_available(:A), 0);

-- 5. soonest-expiring coins are spent first, across lots
select pg_temp.fresh(); select pg_temp.lot(:A, 1000, 50); select pg_temp.lot(:A, 1500, 5);
select pg_temp.place(:A, pg_temp.redeem(:A, 2000), 'paid');
select pg_temp.eq('5-day lot used up', (select consumed_paise from public.wallet_credit_lots where amount_paise = 1500), 1500);
select pg_temp.eq('50-day lot partly used', (select consumed_paise from public.wallet_credit_lots where amount_paise = 1000), 500);

-- 6. online order: reserved while pending, applied when paid
select pg_temp.fresh(); select pg_temp.lot(:A, 2000, 30);
select pg_temp.place(:A, pg_temp.redeem(:A, 1500), 'pending') as o \gset
select pg_temp.eq('pending keeps reservation', (select status from public.wallet_redemptions), 'reserved');
select pg_temp.eq('pending linked to order', (select order_id from public.wallet_redemptions), :'o'::uuid);
select pg_temp.eq('pending holds coins', public.wallet_available(:A), 500);
select pg_temp.st(:'o', 'paid');
select pg_temp.eq('paid applies', (select status from public.wallet_redemptions), 'applied');
select pg_temp.eq('paid takes coins', (select consumed_paise from public.wallet_credit_lots), 1500);

-- 7. abandoned checkout releases coins; late payment re-takes them if still there
select pg_temp.fresh(); select pg_temp.lot(:A, 2000, 30);
select pg_temp.place(:A, pg_temp.redeem(:A, 2000), 'pending') as o \gset
update public.orders set created_at = now() - interval '25 hours' where id = :'o';
select pg_temp.eq('abandoned: coins back in summary', (select available_paise from public.wallet_summary(:A)), 2000);
select pg_temp.eq('abandoned: released', (select status from public.wallet_redemptions), 'released');
select pg_temp.st(:'o', 'paid');
select pg_temp.eq('late payment re-applies', (select status from public.wallet_redemptions), 'applied');
select pg_temp.eq('late payment takes coins', public.wallet_available(:A), 0);
-- late payment when the coins were spent meanwhile
select pg_temp.fresh(); select pg_temp.lot(:A, 2000, 30);
select pg_temp.place(:A, pg_temp.redeem(:A, 2000), 'pending') as o \gset
update public.orders set created_at = now() - interval '25 hours' where id = :'o';
select pg_temp.place(:A, pg_temp.redeem(:A, 2000), 'paid');
select pg_temp.st(:'o', 'paid');
select pg_temp.eq('late payment without coins flagged', (select issue from public.wallet_issues), 'paid after coin reservation lapsed; coins no longer available');
select pg_temp.eq('never negative', public.wallet_available(:A), 0);
-- reservation with no order (save failed) is released after 2 hours
select pg_temp.fresh(); select pg_temp.lot(:A, 2000, 30);
select pg_temp.redeem(:A, 2000);
update public.wallet_redemptions set created_at = now() - interval '3 hours';
select pg_temp.eq('orphan reservation released', (select available_paise from public.wallet_summary(:A)), 2000);
select pg_temp.redeem(:A, 2000) as r \gset
select pg_temp.eq('explicit release works', public.wallet_release(:'r'), true);
select pg_temp.eq('released coins spendable', public.wallet_available(:A), 2000);

-- 8. coins are earned on delivery, once
select pg_temp.fresh();
select pg_temp.place(:A, null, 'paid', 124900) as o \gset
select pg_temp.eq('nothing earned when paid', public.wallet_available(:A), 0);
select pg_temp.st(:'o', 'shipped');
select pg_temp.eq('nothing earned when shipped', public.wallet_available(:A), 0);
select pg_temp.st(:'o', 'delivered');
select pg_temp.eq('earned on delivery', public.wallet_available(:A), 2500);
select pg_temp.eq('order records earning', (select wallet_earned_paise from public.orders where id = :'o'), 2500);
select pg_temp.eq('expires in 60 days', (select (expires_at - now()) between interval '59 days 23 hours' and interval '60 days' from public.wallet_credit_lots), true);
select pg_temp.st(:'o', 'delivered');
select pg_temp.eq('re-saving delivered earns once', public.wallet_available(:A), 2500);

-- 9. delivered → rto/returned: earned coins taken back, redeemed coins returned
select pg_temp.fresh(); select pg_temp.lot(:A, 1000, 30);
select pg_temp.place(:A, pg_temp.redeem(:A, 1000), 'cod_unpaid', 100000) as o \gset
select pg_temp.st(:'o', 'shipped'); select pg_temp.st(:'o', 'delivered');
select pg_temp.eq('earned ₹20, spent ₹10', public.wallet_available(:A), 2000);
select pg_temp.st(:'o', 'rto');
select pg_temp.eq('rto: earned gone, ₹10 back', public.wallet_available(:A), 1000);
select pg_temp.eq('rto: redemption reversed', (select status from public.wallet_redemptions), 'reversed');
select pg_temp.eq('rto: order earning cleared', (select wallet_earned_at from public.orders where id = :'o') is null, true);
select pg_temp.st(:'o', 'returned');
select pg_temp.eq('rto → returned changes nothing', public.wallet_available(:A), 1000);
-- undo back to delivered
select pg_temp.st(:'o', 'delivered');
select pg_temp.eq('undo: redemption re-applied', (select status from public.wallet_redemptions), 'applied');
select pg_temp.eq('undo: earns again', public.wallet_available(:A), 2000);
select pg_temp.eq('no issues on clean round trip', (select count(*)::int from public.wallet_issues), 0);

-- 10. delivered → shipped (undo a wrong "delivered") takes earned coins back
select pg_temp.fresh();
select pg_temp.place(:A, null, 'shipped') as o \gset
select pg_temp.st(:'o', 'delivered'); select pg_temp.st(:'o', 'shipped');
select pg_temp.eq('undo delivered: coins gone', public.wallet_available(:A), 0);
select pg_temp.st(:'o', 'delivered');
select pg_temp.eq('re-delivered: coins back once', public.wallet_available(:A), 2000);

-- 11. returning an order whose coins were already spent never goes negative
select pg_temp.fresh();
select pg_temp.place(:A, null, 'shipped') as o \gset
select pg_temp.st(:'o', 'delivered');
select pg_temp.place(:A, pg_temp.redeem(:A, 2000), 'paid');
select pg_temp.st(:'o', 'returned');
select pg_temp.eq('spent coins: balance stays 0', public.wallet_available(:A), 0);
select pg_temp.eq('spent coins: shortfall recorded', (select shortfall_paise from public.wallet_issues), 2000);
-- partly spent: takes back the rest from other coins
select pg_temp.fresh(); select pg_temp.lot(:A, 3000, 30);
select pg_temp.place(:A, null, 'shipped') as o \gset
select pg_temp.st(:'o', 'delivered');
select pg_temp.place(:A, pg_temp.redeem(:A, 1500), 'paid');
select pg_temp.st(:'o', 'rto');
select pg_temp.eq('earned taken back from remaining coins', public.wallet_available(:A), 1500);
select pg_temp.eq('fully covered: no issue', (select count(*)::int from public.wallet_issues), 0);

-- 12. COD that never arrives: redeemed coins come back, nothing earned
select pg_temp.fresh(); select pg_temp.lot(:A, 2000, 30);
select pg_temp.place(:A, pg_temp.redeem(:A, 2000), 'cod_unpaid') as o \gset
select pg_temp.st(:'o', 'shipped'); select pg_temp.st(:'o', 'rto');
select pg_temp.eq('COD rto returns coins', public.wallet_available(:A), 2000);
select pg_temp.eq('returned coins in a restored lot', (select source from public.wallet_credit_lots where consumed_paise < amount_paise), 'restored');
-- undo, after the customer spent the returned coins
select pg_temp.place(:A, pg_temp.redeem(:A, 2000), 'paid');
select pg_temp.st(:'o', 'shipped');
select pg_temp.eq('undo after spending: never negative', public.wallet_available(:A), 0);
select pg_temp.eq('undo after spending: flagged', (select shortfall_paise from public.wallet_issues), 2000);

-- 13. a redemption cannot be used on another customer's order
select pg_temp.fresh(); select pg_temp.lot(:B, 2000, 30);
select pg_temp.place(:A, pg_temp.redeem(:B, 2000), 'paid');
select pg_temp.eq('other customer refused', (select issue from public.wallet_issues), 'redemption belongs to another customer');
select pg_temp.eq('owner keeps coins reserved, not spent', (select consumed_paise from public.wallet_credit_lots), 0);

-- 14. no earning for wholesale/event/guest orders
select pg_temp.fresh();
select pg_temp.place(:A, null, 'shipped', 100000, 'wholesale') as o \gset
select pg_temp.st(:'o', 'delivered');
select pg_temp.eq('wholesale earns nothing', public.wallet_available(:A), 0);
select pg_temp.place(null, null, 'shipped') as o \gset
select pg_temp.st(:'o', 'delivered');
select pg_temp.eq('guest earns nothing, no issues', (select count(*)::int from public.wallet_credit_lots) + (select count(*)::int from public.wallet_issues), 0);

-- 15. summary: expiring-soon figure
select pg_temp.fresh(); select pg_temp.lot(:A, 1000, 3); select pg_temp.lot(:A, 2000, 40);
select pg_temp.eq('summary available', (select available_paise from public.wallet_summary(:A)), 3000);
select pg_temp.eq('summary expiring soon', (select expiring_soon_paise from public.wallet_summary(:A)), 1000);
select pg_temp.eq('summary expiry date set', (select expiring_soon_at is not null from public.wallet_summary(:A)), true);
select pg_temp.fresh();
select pg_temp.eq('empty wallet summary', (select available_paise::text || '/' || expiring_soon_paise::text || '/' || coalesce(expiring_soon_at::text, 'none') from public.wallet_summary(:A)), '0/0/none');

-- 16. a broken redemption id never blocks the order update
select pg_temp.fresh();
insert into public.orders (user_id, status, wallet_redemption_id, wallet_redeemed_paise) values (:A, 'paid', gen_random_uuid(), 500) returning id as o \gset
select pg_temp.st(:'o', 'shipped');
select pg_temp.eq('order still updated', (select status from public.orders where id = :'o'), 'shipped');
select pg_temp.eq('missing redemption flagged', (select issue from public.wallet_issues limit 1), 'redemption missing');

-- 17. only the service role can call the wallet
select pg_temp.eq('anon cannot redeem', has_function_privilege('anon', 'public.wallet_redeem(uuid,integer)', 'execute'), false);
select pg_temp.eq('authenticated cannot sync', has_function_privilege('authenticated', 'public.wallet_sync_order(uuid)', 'execute'), false);
select pg_temp.eq('service role can redeem', has_function_privilege('service_role', 'public.wallet_redeem(uuid,integer)', 'execute'), true);

\echo ALL SQL TESTS PASSED
