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
  ('yoga-mat-5mm',       'Mat',           155800, 13000, 0.18, 'BE 4406918 — $11.50 FOB, assessable ₹1,342 + BCD/SWS ₹148, + 4.5% port/ICD charges (Affreighter THC+DO, Concor wharfage) = ₹1,558; box ₹130'),
  ('ankle-weights-2lb',  'Cuffs',          86000,  7000, 0.18, 'BE 4406918 — $6.35 FOB, assessable ₹741 + BCD/SWS ₹82, + 4.5% port/ICD charges = ₹860; rigid box ₹70'),
  ('pilates-ring',       'Ring',           35200, 10500, 0.18, 'Quadra $2.60 EXW × ₹96.95 × 1.397 (landed ratio of BE 4406918 incl. port/ICD charges); box ₹105'),
  ('pilates-ball',       'Ball',           44700,     0, 0.18, 'Quadra $3.30 EXW × ₹96.95 × 1.397; first batch BE 4412562 was ₹455 incl. port/ICD charges'),
  ('yoga-block',         'Block',          20300,     0, 0.18, 'Quadra $1.50 EXW × ₹96.95 × 1.397'),
  ('grip-socks',         'Socks (single)', 14000,  1700, 0.05, 'About ₹140 a pair; single paper box ₹17'),
  ('grip-socks-trio',    'Socks Trio',     42000,  2500, 0.05, '3 pairs × ₹140; trio paper box ₹25'),
  ('yoga-belt',          'Belt',            8000,     0, 0.05, 'Best Deal invoices 74 & 99: ₹78 + ₹1.50 woven label (India-made)'),
  ('capsule-1kg',        'Dumbbells 1kg',  92100,  7000, 0.18, 'Quadra $6.80/pair EXW × ₹96.95 × 1.397; rigid box ₹70'),
  ('capsule-2kg',        'Dumbbells 2kg', 142200,  8000, 0.18, 'Quadra $10.50/pair EXW × ₹96.95 × 1.397; rigid box ₹80'),
  ('_kit_box',           'Kit box',            0, 25000, 0.18, 'Pilates kit rigid box ₹250 (the mat ships in its own box)')
on conflict (product_id) do nothing;
