// Repeat customers: two orders from one person on the same day are one purchase.
// Run: node tests/admin/customers.test.js
const assert = require("assert"), Module = require("module");
process.env.ADMIN_PASSWORD = "owner-pass-123";
const T = { orders: [], event_bookings: [], events: [] };
const realLoad = Module._load;
Module._load = function (req, ...rest) {
    if (req === "@supabase/supabase-js") return { createClient: () => ({ from(t) {
        let rows = [...(T[t] || [])];
        const q = { select() { return q; }, eq(k, v) { rows = rows.filter(r => r[k] === v); return q; }, in(k, vs) { rows = rows.filter(r => vs.includes(r[k])); return q; },
            then(res, rej) { return Promise.resolve({ data: rows, error: null }).then(res, rej); } };
        return q;
    } }) };
    return realLoad.call(this, req, ...rest);
};
const auth = require("../../netlify/functions/admin-auth.js");
const fn = require("../../netlify/functions/admin-customers.js");
const o = (id, at, amt, phone, pid) => ({ id, status: "delivered", payment_method: "online", channel: "retail", amount_paise: amt * 100, created_at: at, guest_name: id, guest_phone: phone, items: [{ product_id: pid }] });
T.orders = [
    o("rashi-1", "2026-11-13T05:00:00Z", 8498, "9000000001", "yoga-mat-5mm"),
    o("rashi-2", "2026-11-13T05:20:00Z", 5397, "+91 90000 00001", "pilates-ring"),
    o("back-1", "2026-11-01T05:00:00Z", 1000, "9000000002", "grip-socks"),
    o("back-2", "2026-11-20T05:00:00Z", 2000, "9000000002", "yoga-block"),
    // 11:30 pm and 12:30 am IST are different days
    o("late-1", "2026-11-05T18:00:00Z", 500, "9000000003", "grip-socks"),
    o("late-2", "2026-11-05T19:00:00Z", 500, "9000000003", "grip-socks"),
];
(async () => {
    const { body } = await auth.handler({ httpMethod: "POST", body: JSON.stringify({ password: "owner-pass-123" }) });
    const r = await fn.handler({ httpMethod: "POST", headers: { "x-admin-token": JSON.parse(body).token } });
    const d = JSON.parse(r.body);
    const rashi = d.customers.find(c => c.phone.endsWith("0001"));
    assert.strictEqual(rashi.orders, 1, "same-day split order counts once");
    assert.strictEqual(rashi.productSpend, 13895);
    assert.strictEqual(rashi.history[0].what, "Mat, Ring");
    assert.strictEqual(d.customers.find(c => c.phone.endsWith("0002")).orders, 2, "a later order is still a repeat");
    assert.strictEqual(d.customers.find(c => c.phone.endsWith("0003")).orders, 2, "orders on different IST days stay separate");
    assert.strictEqual(d.summary.repeatBuyers, 2);
    console.log("6 checks passed");
})().catch(e => { console.error(e); process.exit(1); });
