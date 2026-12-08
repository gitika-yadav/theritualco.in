// Orders paid on Razorpay but never confirmed by the browser get settled by the
// webhook or the reconcile cron — once, with the right amount, and only if captured.
// Run: node tests/payments/settle.test.js
const path = require("path");
const crypto = require("crypto");
const assert = require("assert");
const root = path.join(__dirname, "..", "..");
process.env.RAZORPAY_WEBHOOK_SECRET = "whsec_test";
process.env.CART_REMINDER_SECRET = "cron_test";

// ── Fakes: database, Razorpay, and the fulfilment step ──
let rows = [], fulfilled = [], rzPayments = {};
function table() {
    let filters = [], patch = null, lim = Infinity;
    const run = () => rows.filter((r) => filters.every((f) => f(r)));
    const q = {
        select() { return q; },
        update(p) { patch = p; return q; },
        eq(k, v) { filters.push((r) => r[k] === v); return q; },
        lt(k, v) { filters.push((r) => r[k] < v); return q; },
        gt(k, v) { filters.push((r) => r[k] > v); return q; },
        order() { return q; },
        limit(n) { lim = n; return q; },
        maybeSingle() { const r = run(); return Promise.resolve({ data: r[0] || null, error: null }); },
        then(res, rej) {
            let r = run().slice(0, lim);
            if (patch) { r.forEach((x) => Object.assign(x, patch)); r = r.map((x) => ({ id: x.id })); }
            return Promise.resolve({ data: r, error: null }).then(res, rej);
        },
    };
    return q;
}
const Module = require("module");
const realLoad = Module._load;
Module._load = function (req, ...rest) {
    if (req === "@supabase/supabase-js") return { createClient: () => ({ from: table }) };
    if (req === "razorpay") return function () { return { orders: { fetchPayments: async (id) => ({ items: rzPayments[id] || [] }) } }; };
    if (req === "./paid-order") return { fulfilPaidOrder: async ({ order, paymentId, customerEmail }) => { fulfilled.push({ id: order.id, paymentId, customerEmail }); } };
    return realLoad.call(this, req, ...rest);
};
const webhook = require(path.join(root, "netlify/functions/razorpay-webhook.js"));
const reconcile = require(path.join(root, "netlify/functions/reconcile-payments.js"));

const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
const order = (o) => ({ id: "o1", status: "pending", payment_method: "online", razorpay_order_id: "order_A", amount_paise: 349900, guest_email: "c@x.in", created_at: ago(60), ...o });
const pay = (p) => ({ id: "pay_1", order_id: "order_A", status: "captured", amount: 349900, email: "c@x.in", ...p });
const hook = (body, secret = "whsec_test") => {
    const raw = JSON.stringify(body);
    const sig = crypto.createHmac("sha256", secret).update(raw).digest("hex");
    return webhook.handler({ httpMethod: "POST", body: raw, headers: { "x-razorpay-signature": sig, host: "theritualco.in" } });
};
const captured = (p) => ({ event: "payment.captured", payload: { payment: { entity: pay(p) } } });
const reset = () => { rows = []; fulfilled = []; rzPayments = {}; };

let n = 0;
async function check(name, fn) { reset(); await fn(); n++; console.log("ok -", name); }

(async () => {
    await check("webhook: captured payment marks the order paid and fulfils it once", async () => {
        rows = [order()];
        const r = await hook(captured());
        assert.strictEqual(r.statusCode, 200); assert.strictEqual(r.body, "paid");
        assert.strictEqual(rows[0].status, "paid"); assert.strictEqual(rows[0].razorpay_payment_id, "pay_1");
        assert.deepStrictEqual(fulfilled, [{ id: "o1", paymentId: "pay_1", customerEmail: "c@x.in" }]);
        const again = await hook(captured());
        assert.strictEqual(again.body, "already_paid"); assert.strictEqual(fulfilled.length, 1);
    });
    await check("webhook: wrong signature is refused and changes nothing", async () => {
        rows = [order()];
        const r = await hook(captured(), "wrong");
        assert.strictEqual(r.statusCode, 401); assert.strictEqual(rows[0].status, "pending"); assert.strictEqual(fulfilled.length, 0);
    });
    await check("webhook: amount that doesn't match the order is not settled", async () => {
        rows = [order()];
        const r = await hook(captured({ amount: 100 }));
        assert.strictEqual(r.body, "amount_mismatch"); assert.strictEqual(rows[0].status, "pending");
    });
    await check("webhook: order the browser already confirmed is left alone", async () => {
        rows = [order({ status: "paid", razorpay_payment_id: "pay_1" })];
        assert.strictEqual((await hook(captured())).body, "already_paid"); assert.strictEqual(fulfilled.length, 0);
    });
    await check("webhook: other events and unknown orders are ignored", async () => {
        rows = [order()];
        assert.strictEqual((await hook({ event: "payment.failed", payload: { payment: { entity: pay({ status: "failed" }) } } })).body, "ignored");
        assert.strictEqual((await hook(captured({ order_id: "order_EVENT" }))).body, "no order");
        assert.strictEqual(rows[0].status, "pending");
    });
    await check("reconcile: needs the cron secret", async () => {
        assert.strictEqual((await reconcile.handler({ queryStringParameters: {} })).statusCode, 401);
    });
    await check("reconcile: settles paid-but-pending orders, skips unpaid, recent, old and COD", async () => {
        rows = [
            order({ id: "lost" }),
            order({ id: "unpaid", razorpay_order_id: "order_B" }),
            order({ id: "recent", razorpay_order_id: "order_C", created_at: ago(2) }),
            order({ id: "old", razorpay_order_id: "order_D", created_at: ago(60 * 24 * 8) }),
            order({ id: "cod", payment_method: "cod", status: "cod_unpaid", razorpay_order_id: "ritual_cod_1" }),
        ];
        rzPayments = { order_A: [pay({ status: "failed", id: "pay_0" }), pay()], order_B: [pay({ order_id: "order_B", status: "failed" })], order_C: [pay({ order_id: "order_C" })], order_D: [pay({ order_id: "order_D" })] };
        const dry = JSON.parse((await reconcile.handler({ queryStringParameters: { secret: "cron_test", dry: "1" } })).body);
        assert.strictEqual(dry.paid.length, 1); assert.strictEqual(rows[0].status, "pending"); assert.strictEqual(fulfilled.length, 0);
        const rep = JSON.parse((await reconcile.handler({ queryStringParameters: { secret: "cron_test" }, headers: { host: "theritualco.in" } })).body);
        assert.strictEqual(rep.checked, 2); assert.strictEqual(rep.unpaid, 1);
        assert.deepStrictEqual(rep.paid, [{ id: "lost", payment: "pay_1" }]);
        assert.deepStrictEqual(rows.map((r) => r.status), ["paid", "pending", "pending", "pending", "cod_unpaid"]);
        assert.strictEqual(fulfilled.length, 1);
    });
    console.log(`${n} checks passed`);
})().catch((e) => { console.error("FAIL:", e); process.exit(1); });
