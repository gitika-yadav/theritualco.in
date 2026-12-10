-- What Delhivery charges for each shipment (pre-GST, rupees × 100), filled in by delhivery-sync
-- from Delhivery's own rate card for that AWB. RTO orders include the return leg.
alter table orders add column if not exists shipping_cost_paise integer;
alter table orders add column if not exists shipping_cost_detail jsonb;
alter table orders add column if not exists shipping_cost_at timestamptz;
