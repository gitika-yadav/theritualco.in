// CM1 → CM4 maths for the Analytics page.
// Run: node tests/analytics/margins.test.js
const assert = require("assert");
const { contributionMargins, _units } = require("../../netlify/functions/shared/unit-economics");

const costs = [
  { product_id: "yoga-mat-5mm", landed_cost_paise: 164600, packaging_paise: 13000, gst_rate: 0.18 },
  { product_id: "pilates-ball", landed_cost_paise: 47200, packaging_paise: 0, gst_rate: 0.18 },
  { product_id: "grip-socks", landed_cost_paise: 14000, packaging_paise: 1700, gst_rate: 0.05 },
  { product_id: "grip-socks-trio", landed_cost_paise: 42000, packaging_paise: 2500, gst_rate: 0.05 },
  { product_id: "capsule-2kg", landed_cost_paise: null, packaging_paise: 8000, gst_rate: 0.18 },
  { product_id: "_kit_box", landed_cost_paise: 0, packaging_paise: 25000 },
];
const mat = { status: "paid", payment_method: "online", channel: "retail", amount_paise: 499900, shipping_address: "Delhi",
  items: [{ product_id: "yoga-mat-5mm", unit_paise: 499900, quantity: 1 }] };
let n = 0; const ok = (name, f) => { f(); n++; console.log("ok -", name); };

ok("one mat online: CM1, CM2 and fees add up", () => {
  const m = contributionMargins([mat], costs, 0, 30).d2c;
  assert.strictEqual(m.net_revenue, 4236);          // 4999 / 1.18
  assert.strictEqual(m.product_cost, 1646);
  assert.strictEqual(m.cm1, 2590);
  assert.strictEqual(m.packaging, 130);
  assert.strictEqual(m.shipping, 206);             // 60 + 45 × 3.25 kg
  assert.strictEqual(m.payment_fees, 100);         // 2% of 4999
  assert.strictEqual(m.cm2, 2590 - 130 - 206 - 100);
});
ok("Meta spend and gifts hit CM3; fixed costs only CM4 of the total", () => {
  const gift = { status: "gifted", payment_method: "creator_gift", channel: "retail", amount_paise: 0, items: [{ product_id: "pilates-ball", unit_paise: 0, quantity: 1 }] };
  const r = contributionMargins([mat, gift], costs, 1000, 30);
  assert.strictEqual(r.d2c.giveaways, 472 + 60 + 18);   // ball + courier (0.39 kg)
  assert.strictEqual(r.d2c.cm3, r.d2c.cm2 - 1000 - 550);
  assert.strictEqual(r.total.fixed_costs, 64500);
  assert.strictEqual(r.total.cm4, r.total.cm3 - 64500);
  assert.strictEqual(r.studios.orders, 0);
});
ok("complete kit: 2 kit boxes + mat box; sculpt kit: 1 kit box + ring box; socks trio uses the trio box", () => {
  const kit = { status: "delivered", payment_method: "cod", channel: "retail", amount_paise: 600000, shipping_address: "x",
    items: [{ product_id: "pilates-complete-kit", is_kit: true, unit_paise: 600000, quantity: 1, kit_components: [
      { product_id: "yoga-mat-5mm", quantity: 1 }, { product_id: "pilates-ball", quantity: 1 }] }] };
  const trio = { status: "paid", payment_method: "online", channel: "retail", amount_paise: 149900, shipping_address: "x",
    items: [{ product_id: "grip-socks-trio", is_kit: true, unit_paise: 149900, quantity: 1, kit_components: [{ product_id: "grip-socks", quantity: 3 }] }] };
  const k = contributionMargins([kit], costs, 0, 7).d2c;
  assert.strictEqual(k.product_cost, 1646 + 472);
  assert.strictEqual(k.packaging, 130 + 2 * 250);
  const sculpt = { ...kit, items: [{ product_id: "pilates-sculpt-kit", is_kit: true, unit_paise: 600000, quantity: 1, kit_components: [
      { product_id: "pilates-ring", quantity: 1 }, { product_id: "pilates-ball", quantity: 1 }] }] };
  const ringCosts = [...costs, { product_id: "pilates-ring", landed_cost_paise: 35200, packaging_paise: 10500, gst_rate: 0.18 }];
  const sc = contributionMargins([sculpt], ringCosts, 0, 7).d2c;
  assert.strictEqual(sc.packaging, 105 + 250);
  assert.strictEqual(k.payment_fees, 45);
  const t = contributionMargins([trio], costs, 0, 7).d2c;
  assert.strictEqual(t.product_cost, 420);
  assert.strictEqual(t.packaging, 25);
  assert.strictEqual(t.net_revenue, Math.round(1499 / 1.05));
});
ok("actual Delhivery charge replaces the estimate and the COD fee; RTOs cost both legs", () => {
  const cod = { status: "delivered", payment_method: "cod", channel: "retail", amount_paise: 499900, shipping_address: "Mumbai 400013",
    shipping_cost_paise: 18450, items: [{ product_id: "yoga-mat-5mm", unit_paise: 499900, quantity: 1 }] };
  const rto = { status: "rto", payment_method: "cod", channel: "retail", amount_paise: 499900, shipping_address: "Pune 411001",
    shipping_cost_paise: 30000, items: [{ product_id: "yoga-mat-5mm", unit_paise: 499900, quantity: 1 }] };
  const m = contributionMargins([cod, rto, mat], costs, 0, 7).d2c;
  assert.strictEqual(m.orders, 2);
  assert.strictEqual(m.rto_orders, 1);
  assert.strictEqual(m.shipping_actual, 2);
  assert.strictEqual(m.shipping_estimated, 1);
  const matEstimate = Math.round(60 + 45 * 3.25);
  assert.strictEqual(m.shipping, Math.round(184.5 + 300 + matEstimate));
  assert.strictEqual(m.payment_fees, Math.round(4999 * 0.02)); // no ₹45 COD estimate on the synced COD order
});
ok("studio orders ship in the factory carton: no packaging cost", () => {
  const st = { ...mat, channel: "wholesale", items: [{ product_id: "yoga-mat-5mm", unit_paise: 399900, quantity: 10 }] };
  const m = contributionMargins([st], costs, 0, 7).studios;
  assert.strictEqual(m.packaging, 0);
  assert.strictEqual(m.product_cost, 16460);
});
ok("studios are kept apart, self pickup has no courier, missing costs are listed", () => {
  const studio = { status: "delivered", payment_method: "wholesale", channel: "wholesale", amount_paise: 300000, shipping_address: "Self pickup",
    items: [{ product_id: "capsule-2kg", unit_paise: 299900, quantity: 1 }] };
  const r = contributionMargins([mat, studio], costs, 0, 7);
  assert.strictEqual(r.studios.orders, 1);
  assert.strictEqual(r.studios.shipping, 0);
  assert.deepStrictEqual(r.missing_costs, ["capsule-2kg"]);
});
ok("cancelled, pending and event orders are ignored", () => {
  const r = contributionMargins([{ ...mat, status: "cancelled" }, { ...mat, status: "pending" }, { ...mat, payment_method: "event_gift" }], costs, 0, 7);
  assert.strictEqual(r.total.orders, 0);
});
assert.deepStrictEqual(_units({ product_id: "x", quantity: 2 }), [{ product_id: "x", qty: 2 }]);
console.log(`${n} checks passed`);
