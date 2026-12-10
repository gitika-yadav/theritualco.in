// /admin/inventory maths. Run: node tests/inventory/insights.test.js
const assert = require("assert");
const { inventoryInsights, unitsOf } = require("../../netlify/functions/shared/inventory-insights");
let n = 0; const ok = (name, f) => { f(); n++; console.log("ok -", name); };

const inv = [
    { product_id: "yoga-mat-5mm", color: "Coffee", sku: "MAT-LCF-STD", stock: 10, damaged: 2 },
    { product_id: "pilates-ring", color: "Coffee", sku: "RNG-LCF-STD", stock: 30 },
    { product_id: "grip-socks", color: "Pink", sku: "SCK-PNK-STD", stock: 50 },
    { product_id: "grip-socks", color: "Cream", sku: "SCK-CRM-STD", stock: 50 },
    { product_id: "grip-socks", color: "Coffee", sku: "SCK-LCF-STD", stock: 50 },
    { product_id: "yoga-belt", color: "Pink", sku: "BLT-PNK-8FT", stock: 0 },
];
const day = "2026-12-10T08:00:00Z";

ok("kits and the socks trio break into coloured pieces", () => {
    const kit = unitsOf({ product_id: "pilates-starter-kit", color: "Coffee", quantity: 2 });
    assert.deepStrictEqual(kit.find(u => u.product_id === "yoga-mat-5mm"), { product_id: "yoga-mat-5mm", colour: "Coffee", qty: 2 });
    const trio = unitsOf({ product_id: "grip-socks-trio", color: "Cream / Pink / Coffee", quantity: 1 });
    assert.deepStrictEqual(trio.map(u => u.colour).sort(), ["Coffee", "Cream", "Pink"]);
    const pinkYoga = unitsOf({ product_id: "yoga-essentials-kit", color: "Pink", quantity: 1 });
    assert.strictEqual(pinkYoga.find(u => u.product_id === "yoga-belt").colour, "Cream"); // no pink belt
});

ok("units out, channels, runway and status", () => {
    const orders = [
        { created_at: day, status: "delivered", channel: "retail", payment_method: "online", items: [{ product_id: "pilates-starter-kit", color: "Coffee", quantity: 1 }] },
        { created_at: day, status: "paid", channel: "wholesale", payment_method: "wholesale", items: [{ product_id: "yoga-mat-5mm", color: "Coffee", quantity: 5 }] },
        { created_at: day, status: "rto", channel: "retail", payment_method: "cod", items: [{ product_id: "yoga-mat-5mm", color: "Coffee", quantity: 1 }] },
        { created_at: day, status: "cancelled", channel: "retail", payment_method: "cod", items: [{ product_id: "yoga-mat-5mm", color: "Coffee", quantity: 1 }] },
    ];
    const r = inventoryInsights(inv, orders, [{ product_id: "yoga-mat-5mm", landed_cost_paise: 150000 }], { today: "2026-12-10", velocityDays: 30 });
    const mat = r.products.find(p => p.id === "yoga-mat-5mm").skus[0];
    assert.strictEqual(mat.out_30, 6);
    assert.deepStrictEqual(mat.by_channel, { website: 1, studio: 5 });
    assert.strictEqual(mat.days_cover, Math.round(10 / (6 / 30)));      // 50 days at all-order speed
    assert.strictEqual(mat.days_cover_retail, Math.round(10 / (1 / 30))); // 300 days at website speed
    assert.strictEqual(mat.stock_value, 15000);
    assert.strictEqual(r.daily[r.daily.length - 1], 7); // mat 6 + ring 1
});

ok("a colour never stocked or sold is not shown; a sold-out colour is", () => {
    const r = inventoryInsights(inv, [], [], { today: "2026-12-10" });
    assert.ok(!r.products.some(p => p.skus.some(s => s.sku === "BLT-PNK-8FT")));
    const inv2 = inv.concat([{ product_id: "yoga-block", color: "Pink", sku: "BLK-PNK-STD", stock: 0 }]);
    const r2 = inventoryInsights(inv2, [{ created_at: day, status: "delivered", channel: "retail", items: [{ product_id: "yoga-block", color: "Pink", quantity: 1 }] }], [], { today: "2026-12-10" });
    assert.strictEqual(r2.products.find(p => p.id === "yoga-block").skus[0].status, "sold_out");
});

ok("a never-stocked launch with units on order shows as launching, valued at cost and retail", () => {
    const inv3 = [{ product_id: "resistance-loops", color: "Pink", sku: "LOP-PNK-SET", stock: 0, active: false, price_paise: 149900 }];
    const r = inventoryInsights(inv3, [], [{ product_id: "resistance-loops", landed_cost_paise: 52800 }], {
        today: "2026-12-10", incoming: [{ product_id: "resistance-loops", colour: "Pink", qty: 20, eta: "2027-01-20", ref: "PO" }],
    });
    const s = r.products.find(p => p.id === "resistance-loops").skus[0];
    assert.strictEqual(s.status, "launching");
    assert.strictEqual(r.totals.sold_out, 0);
    assert.strictEqual(r.totals.incoming_retail_value, 29980);
    assert.strictEqual(r.totals.incoming_value, 10560);
});

console.log(`${n} checks passed`);
