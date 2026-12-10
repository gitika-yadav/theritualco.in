-- Per-unit costs for the CM1/CM2/CM3 dashboard (admin/analytics.html).
-- landed_cost_paise: what one unit costs you in hand (product + freight + customs duty, ex-GST). NULL = not entered yet.
-- packaging_paise: the product's own box (Balaji Packaging invoices BPS/26-27/045, 047, 050, 051, ex-GST).
-- gst_rate: GST on the selling price.
create table if not exists public.product_costs (
  product_id text primary key,
  label text not null,
  landed_cost_paise integer check (landed_cost_paise is null or landed_cost_paise >= 0),
  packaging_paise integer not null default 0 check (packaging_paise >= 0),
  gst_rate numeric not null default 0.18,
  notes text,
  updated_at timestamptz not null default now()
);
alter table public.inventory add column if not exists damaged integer not null default 0 check (damaged >= 0);
alter table public.product_costs enable row level security;

insert into public.product_costs (product_id, label, landed_cost_paise, packaging_paise, gst_rate, notes) values
  ('yoga-mat-5mm',       'Mat',            164600, 13000, 0.18, 'Recorded cost ₹1,151 × 1.43 (freight 30%, duty 10%); box ₹130'),
  ('ankle-weights-2lb',  'Cuffs',           90900,  7000, 0.18, 'Recorded cost ₹636 × 1.43; rigid box ₹70'),
  ('pilates-ring',       'Ring',            37200, 10500, 0.18, 'Recorded cost ₹260 × 1.43; box ₹105'),
  ('pilates-ball',       'Ball',            47200,     0, 0.18, 'Recorded cost ₹330 × 1.43; no box'),
  ('yoga-block',         'Block',           21500,     0, 0.18, 'Recorded cost ₹150 × 1.43; no box'),
  ('grip-socks',         'Socks (single)',  14000,  1700, 0.05, 'About ₹140 a pair; single paper box ₹17'),
  ('grip-socks-trio',    'Socks Trio',      42000,  2500, 0.05, '3 pairs × ₹140; trio paper box ₹25'),
  ('yoga-belt',          'Belt',             null,     0, 0.05, 'India-made; cost not entered yet'),
  ('capsule-1kg',        'Dumbbells 1kg',    null,  7000, 0.18, 'Cost not entered yet; rigid box ₹70'),
  ('capsule-2kg',        'Dumbbells 2kg',    null,  8000, 0.18, 'Cost not entered yet; rigid box ₹80'),
  ('_kit_box',           'Kit box',             0, 25000, 0.18, 'Pilates kit rigid box ₹250 (the mat ships in its own box)')
on conflict (product_id) do nothing;
