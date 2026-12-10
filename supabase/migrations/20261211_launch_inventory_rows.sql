-- Stock-0, inactive inventory rows for the four upcoming launches (Quadra QF029261113040),
-- so /admin/inventory can show them as arriving. active=false keeps them off the shop,
-- get-inventory and get-availability; flip active and set stock when the units land.
insert into inventory (product_id, product_name, color, sku, stock, sold, early_bird_limit, price_paise, early_bird_price_paise, active)
select v.product_id, v.product_name, c.color, v.sku_prefix || '-' || c.code || v.sku_suffix, 0, 0, 0, v.price, v.price, false
from (values
    ('weighted-ring-1',     'Weighted Ring 5 lb',  'WRG', '-5LB',  300000),
    ('weighted-ring-2',     'Weighted Ring 8 lb',  'WRG', '-8LB',  400000),
    ('weighted-ring-3',     'Weighted Ring 10 lb', 'WRG', '-10LB', 500000),
    ('barbell-curve-7.5kg', 'The Ritual Bar',      'BAR', '-15LB', 600000),
    ('resistance-bands',    'The Ritual Bands',    'BND', '-SET',  149900),
    ('resistance-loops',    'The Ritual Loops',    'LOP', '-SET',  149900)
) as v(product_id, product_name, sku_prefix, sku_suffix, price)
cross join (values ('Black','BLK'), ('Cream','CRM'), ('Pink','PNK'), ('Coffee','LCF')) as c(color, code)
-- the fabric bands come in pink, black and brown only
where not (v.product_id = 'resistance-bands' and c.color = 'Cream')
on conflict (product_id, color) do nothing;

insert into product_costs (product_id, label, landed_cost_paise, packaging_paise, gst_rate, notes)
values ('resistance-loops', 'Silicone resistance loops (set)', 52800, 0, 0.18,
        'Quadra QF029261113040: $3.90/set EXW × ₹96.95 × 1.397')
on conflict (product_id) do nothing;
