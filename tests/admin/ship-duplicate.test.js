// Re-shipping an order whose earlier AWB was cancelled: Delhivery rejects the
// reused order ref as a duplicate, so the booking retries as TRC-XXXX-R2.
// Run: node tests/admin/ship-duplicate.test.js
const assert = require("assert"), Module = require("module");
process.env.ADMIN_PASSWORD = "owner-pass-123";
process.env.DELHIVERY_TOKEN = "test";
const order = { id: "9f969919-aaaa-bbbb-cccc-000000000000", status: "paid", payment_method: "online", amount_paise: 149700, guest_name: "Rushali Parikh",
    guest_phone: "9820000000", shipping_address: "203 Panorama Building, Walkeshwar Road, Mumbai, Maharashtra, 400006",
    items: [{ product_id: "grip-socks", product_name: "The Ritual Grip Socks", color: "Coffee", quantity: 2, unit_paise: 69900 }] };
const saved = [];
const realLoad = Module._load;
Module._load = function (req, ...rest) {
    if (req === "@supabase/supabase-js") return { createClient: () => ({
        from() {
            let upd = null;
            const q = { select: () => q, eq: () => (upd ? Promise.resolve(saved.push(upd) && { error: null }) : q), order: () => q, limit: () => q,
                single: () => Promise.resolve({ data: order, error: null }), maybeSingle: () => Promise.resolve({ data: null, error: null }),
                update(u) { upd = u; return q; }, insert: () => Promise.resolve({ error: null }),
                then: (res) => Promise.resolve({ data: [], error: null }).then(res) };
            return q;
        },
    }) };
    return realLoad.call(this, req, ...rest);
};
const refs = [];
let dupes = 1;
global.fetch = async (url, opts) => {
    const data = JSON.parse(decodeURIComponent(String(opts.body).replace(/^format=json&data=/, "")));
    refs.push(data.shipments[0].order);
    const body = dupes-- > 0
        ? { packages: [{ status: "Fail", remarks: ["Duplicate order id"], waybill: "" }], rmk: "Duplicate order id" }
        : { packages: [{ status: "Success", waybill: "60026310009999" }] };
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
};
const auth = require("../../netlify/functions/admin-auth.js");
const fn = require("../../netlify/functions/delhivery-ship.js");
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
(async () => {
    const token = JSON.parse((await auth.handler({ httpMethod: "POST", body: JSON.stringify({ password: "owner-pass-123" }) })).body).token;
    const ship = () => fn.handler({ httpMethod: "POST", headers: { "x-admin-token": token },
        body: JSON.stringify({ action: "create", order_id: order.id, shipment: { weight_g: 300, l: 20, w: 15, h: 6 } }) });

    let r = await ship();
    ok(r.statusCode === 200 && JSON.parse(r.body).waybill === "60026310009999", "booking goes through after a duplicate-ref rejection");
    ok(refs[0] === "TRC-9F969919" && refs[1] === "TRC-9F969919-R2", "retried with -R2");
    ok(saved.some(u => u.tracking_number === "60026310009999"), "new AWB saved on the order");

    refs.length = 0; dupes = 0; saved.length = 0;
    global.fetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ packages: [{ status: "Fail", remarks: ["Pincode not serviceable"] }] }) });
    r = await ship();
    ok(r.statusCode === 502 && /not serviceable/.test(JSON.parse(r.body).error) && !saved.length, "other errors are not retried and nothing is saved");
    console.log(`ship-duplicate: ${n} checks passed`);
})().catch(e => { console.error(e); process.exit(1); });
