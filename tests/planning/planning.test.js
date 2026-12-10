// Planning pages: reorder maths, money owed, waitlist demand, cash inputs, event-pool units.
// Run: node tests/planning/planning.test.js
const assert = require("assert");
const Module = require("module");
const origLoad = Module._load;
Module._load = function (request, ...rest) {
    if (request === "@supabase/supabase-js") return { createClient: () => ({}) };
    if (request === "googleapis") return { google: {} };
    return origLoad.call(this, request, ...rest);
};
const path = require("path");
const root = path.join(__dirname, "..", "..");
const RP = require(path.join(root, "javascript/reorder-plan.js"));
const { owedFrom } = require(path.join(root, "netlify/functions/shared/receivables.js"));
const waitlist = require(path.join(root, "netlify/functions/admin-waitlist.js"))._test;
const cash = require(path.join(root, "netlify/functions/admin-cash.js"))._test;
const { inventoryInsights } = require(path.join(root, "netlify/functions/shared/inventory-insights.js"));

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log("ok - " + name); };
const P = { leadDays: 75, safetyDays: 21, coverDays: 120, growthPct: 0, roundTo: 10, minQty: 0, basis: "all" };
const today = "2026-12-11";

ok("reorder: a fast seller with nothing on order is due now", () => {
    const r = RP.planSku({ sku: "MAT-LCF", stock: 12, per_day: 1, per_day_retail: 0.5, incoming_qty: 0, incoming: [], unit_cost: 1558, unit_price: 4999 }, P, today);
    assert.strictEqual(r.urgency, "now");
    assert.strictEqual(r.runs_out_in, 12);
    // order today, lands in 75 days with 0 left: needs 120 + 21 days of stock = 141 → 150
    assert.strictEqual(r.qty, 150);
    assert.strictEqual(r.landed, 150 * 1558);
    assert.strictEqual(r.supplier, Math.round(150 * 1558 / RP.LANDED_TO_EXW));
});

ok("reorder: stock on order pushes the date out and flags a sell-out gap", () => {
    const s = { sku: "AKW-LCF", stock: 10, per_day: 1, per_day_retail: 1, incoming_qty: 100, incoming: [{ eta: "2027-01-20", qty: 100 }], unit_cost: 860, unit_price: 3499 };
    const r = RP.planSku(s, P, today);
    assert.strictEqual(r.gap, 30);              // shelf empty after 10 days, shipment in 40
    assert.strictEqual(r.runs_out_in, 140);     // 40 days + 100 units
    assert.strictEqual(r.order_by_in, 140 - 96);
    assert.strictEqual(r.urgency, "later");
    assert.strictEqual(r.qty, 120);            // lands with 21 left → 141 − 21 = 120
});

ok("reorder: growth, website-only basis, minimum order and idle SKUs", () => {
    const s = { sku: "X", stock: 500, per_day: 1, per_day_retail: 0.5, incoming_qty: 0, incoming: [] };
    assert.ok(RP.planSku(s, { ...P, growthPct: 100 }, today).runs_out_in === 250);
    assert.ok(RP.planSku(s, { ...P, basis: "retail" }, today).runs_out_in === 1000);
    const small = RP.planSku({ ...s, stock: 0 }, { ...P, minQty: 200 }, today);
    assert.strictEqual(small.qty, 200);
    assert.strictEqual(RP.planSku({ ...s, per_day: 0 }, P, today).urgency, "idle");
    const t = RP.plan([{ name: "Mat", skus: [s, { ...s, stock: 0, sku: "Y" }] }], P, today);
    assert.strictEqual(t.rows[0].sku, "Y");
    assert.strictEqual(t.totals.now.skus, 1);
});

ok("reorder: India-made socks and belts use their own short lead time and no import mark-up", () => {
    const s = { sku: "SCK", product_id: "grip-socks", stock: 100, per_day: 2, per_day_retail: 2, incoming_qty: 0, incoming: [], unit_cost: 140 };
    const p = { ...P, localProducts: ["grip-socks"], localLeadDays: 15 };
    const r = RP.planSku(s, p, today);
    assert.strictEqual(r.order_by_in, 50 - 15 - 21);
    assert.strictEqual(r.supplier, r.landed);
    assert.strictEqual(RP.planSku({ ...s, product_id: "pilates-ball" }, p, today).order_by_in, 50 - 75 - 21);
});

ok("money owed: part-paid and unpaid studio orders, not paid, legacy or dead ones", () => {
    const o = (id, amt, paid, extra) => ({ id, created_at: "2026-11-17T06:30:00Z", guest_name: id, status: "delivered", channel: "wholesale", payment_method: "wholesale", amount_paise: amt * 100, amount_paid_paise: paid == null ? null : paid * 100, items: [{ product_name: "Mat", quantity: 2 }], ...extra });
    const rows = owedFrom([
        o("sanjana", 123202, 83000), o("namrata", 79078, 0), o("legacy", 17688, null), o("reap", 6745, 6745),
        o("gone", 5000, 0, { status: "cancelled" }), { ...o("paise", 0, 0), amount_paise: 2842560, amount_paid_paise: 2842500 }, o("gift", 5000, 0, { payment_method: "creator_gift" }),
    ], [{ order_id: "namrata", expected_on: "2026-12-15", note: "Said this week" }], "2026-12-11");
    assert.deepStrictEqual(rows.map(r => r.id).sort(), ["namrata", "sanjana"]);
    const s = rows.find(r => r.id === "sanjana");
    assert.strictEqual(s.due, 40202);
    assert.strictEqual(s.days_outstanding, 24);
    assert.strictEqual(rows.find(r => r.id === "namrata").expected_on, "2026-12-15");
    assert.strictEqual(s.items, "Mat ×2");
    assert.strictEqual(owedFrom([o("k", 100, 0, { items: [{ product_name: "The Ritual Ring (Pre-order)", color: "Coffee", quantity: 8 }] })], [], "2026-12-11")[0].items, "The Ritual Ring oat latte ×8");
});

ok("waitlist: launch sign-ups grouped by product, weight and colour; homepage rows counted apart", () => {
    const r = waitlist.summarise([
        ["A", "a@x.in", "9", "Coffee", "2026-12-10T10:00:00Z", "", "launch:the-ritual-weighted-ring:10lb"],
        ["A", "a@x.in", "9", "Pink", "2026-12-10T11:00:00Z", "", "launch:the-ritual-weighted-ring:5lb"],
        ["B", "b@x.in", "9", "Oat Latte", "2026-12-11T10:00:00Z", "", "launch:the-ritual-loops"],
        ["C", "c@x.in", "9", "", "2026-12-11T10:00:00Z", "", ""],
    ]);
    const ring = r.products.find(p => p.slug === "the-ritual-weighted-ring");
    assert.strictEqual(ring.total, 2);
    assert.strictEqual(ring.unique, 1);
    assert.deepStrictEqual(ring.weights, { "10lb": 1, "5lb": 1 });
    assert.strictEqual(ring.incoming.Coffee, 90);   // 30 of each weight on the Quadra order
    assert.strictEqual(r.products.find(p => p.slug === "the-ritual-loops").colours.Coffee, 1);
    assert.strictEqual(r.general_waitlist, 1);
    assert.strictEqual(r.people.length, 3);
});

ok("cash: settings are cleaned and sales cash leaves out studios, events and gifts", () => {
    const s = cash.cleanSettings({ bank_balance: "250000", balance_as_of: "2026-12-11", meta_per_day: "", one_offs: [{ label: "Quadra balance", amount: "500000", date: "2027-01-05" }, { label: "", amount: 1, date: "2027-01-01" }] });
    assert.strictEqual(s.bank_balance, 250000);
    assert.strictEqual(s.meta_per_day, 0);
    assert.strictEqual(s.fixed_per_month, 64500);
    assert.deepStrictEqual(s.one_offs, [{ label: "Quadra balance", amount: 500000, date: "2027-01-05", dir: "out" }]);
    const order = (amt, extra) => ({ status: "delivered", payment_method: "online", channel: "retail", amount_paise: amt * 100, items: [{ product_id: "yoga-mat-5mm", quantity: 1, unit_paise: amt * 100 }], shipping_cost_paise: 20000, ...extra });
    const r = cash.salesCash([order(4999), order(9999, { channel: "wholesale" }), order(0, { payment_method: "creator_gift" }), order(3000, { channel: "event" })],
        [{ product_id: "yoga-mat-5mm", landed_cost_paise: 155800, packaging_paise: 10000, gst_rate: 0.18 }]);
    assert.strictEqual(r.gross, 4999);
    assert.strictEqual(r.cash_per_day, Math.round((4999 - 100 - 200 - 4999 * 0.02) / 30));
});

ok("inventory: lines taken from the event pool don't count as shelf units out", () => {
    const inv = [{ product_id: "ankle-weights-2lb", color: "Coffee", sku: "AKW-LCF-2LB", stock: 11 }];
    const day = "2026-12-01T06:00:00Z";
    const r = inventoryInsights(inv, [
        { created_at: day, status: "delivered", channel: "event", payment_method: "event_stock", items: [{ product_id: "ankle-weights-2lb", color: "Coffee", quantity: 10, from_event_pool: true }] },
        { created_at: day, status: "delivered", channel: "retail", payment_method: "online", items: [{ product_id: "ankle-weights-2lb", color: "Coffee", quantity: 1 }] },
    ], [], { today: "2026-12-10" });
    assert.strictEqual(r.products[0].skus[0].out_30, 1);
});

console.log(`${n} checks passed`);
