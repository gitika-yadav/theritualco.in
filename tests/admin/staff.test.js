// Staff login: STAFF_PASSWORD gets a staff token that works for orders/shipping/events
// but is refused by owner-only reports and by functions that only accept owner tokens.
// Run: node tests/admin/staff.test.js
const path = require("path");
const fs = require("fs");
const assert = require("assert");
const root = path.join(__dirname, "..", "..");
process.env.ADMIN_PASSWORD = "owner-pass-123";
process.env.STAFF_PASSWORD = "staff-pass-456";

// No database here: any function that reaches Supabase fails the test, so a 401 proves the
// role check ran first.
const Module = require("module");
const realLoad = Module._load;
Module._load = function (req, ...rest) {
    if (req === "@supabase/supabase-js") return { createClient: () => (global.FAKE_DB ? global.FAKE_DB() : new Proxy({}, { get() { throw new Error("reached the database"); } })) };
    return realLoad.call(this, req, ...rest);
};

const fnPath = (f) => path.join(root, "netlify/functions", f);
const fresh = (f) => { delete require.cache[require.resolve(fnPath(f))]; return require(fnPath(f)); };
const auth = fresh("admin-auth.js");
const { verifyAdminToken, verifyOwnerToken, adminRole } = fresh("shared/verify-admin-token.js");

let n = 0;
async function check(name, fn) { await fn(); n++; console.log("ok -", name); }
const login = async (password) => {
    const r = await auth.handler({ httpMethod: "POST", body: JSON.stringify({ password }) });
    return { status: r.statusCode, ...(r.statusCode === 200 ? JSON.parse(r.body) : {}) };
};

(async () => {
    const owner = await login("owner-pass-123");
    const staff = await login("staff-pass-456");

    await check("owner password → owner token in the old format (existing pages keep working)", async () => {
        assert.strictEqual(owner.role, "owner");
        assert.strictEqual(owner.token.split(".").length, 2);
        assert.strictEqual(adminRole(owner.token), "owner");
    });
    await check("staff password → staff token", async () => {
        assert.strictEqual(staff.role, "staff");
        assert.strictEqual(staff.token.split(".")[1], "staff");
        assert.strictEqual(adminRole(staff.token), "staff");
    });
    await check("wrong password is refused", async () => {
        assert.strictEqual((await login("nope")).status, 401);
    });
    await check("both can use orders/shipping; only owner passes the owner check", async () => {
        assert.ok(verifyAdminToken(owner.token) && verifyAdminToken(staff.token));
        assert.ok(verifyOwnerToken(owner.token));
        assert.ok(!verifyOwnerToken(staff.token));
    });
    await check("a staff token can't be turned into an owner token, or forged", async () => {
        const [exp, , sig] = staff.token.split(".");
        assert.strictEqual(adminRole(`${exp}.${sig}`), null);
        const [oexp, osig] = owner.token.split(".");
        assert.strictEqual(adminRole(`${oexp}.staff.${osig}`), null);
        assert.strictEqual(adminRole(`${Date.now() + 1e6}.staff.${"0".repeat(64)}`), null);
    });
    await check("expired tokens are refused", async () => {
        const { signAdminPayload } = require(fnPath("shared/verify-admin-token.js"));
        const old = String(Date.now() - 1000);
        assert.strictEqual(adminRole(`${old}.staff.${signAdminPayload(old + ".staff")}`), null);
    });
    await check("no STAFF_PASSWORD set → no staff login", async () => {
        const saved = process.env.STAFF_PASSWORD; delete process.env.STAFF_PASSWORD;
        assert.strictEqual((await login("staff-pass-456")).status, 401);
        process.env.STAFF_PASSWORD = saved;
    });
    await check("revenue reports and compliance refuse staff before touching the database", async () => {
        for (const f of ["admin-analytics.js", "admin-monthly.js", "admin-customers.js", "compliance.js"]) {
            const h = fresh(f).handler;
            const ev = (t) => ({ httpMethod: ["admin-customers.js", "admin-analytics.js"].includes(f) ? "POST" : "GET", headers: { "x-admin-token": t, authorization: "Bearer " + t }, body: "{}", queryStringParameters: {} });
            const r = await h(ev(staff.token));
            assert.strictEqual(r.statusCode, 401, f + " let staff in");
        }
    });
    await check("bulk delete (own token check) refuses staff", async () => {
        const r = await fresh("admin-delete-orders.js").handler({ httpMethod: "POST", headers: { "x-admin-token": staff.token }, body: JSON.stringify({ mode: "pending" }) });
        assert.strictEqual(r.statusCode, 401);
    });
    await check("orders page hides money figures and delete buttons for staff", async () => {
        const html = fs.readFileSync(path.join(root, "admin/orders.html"), "utf8");
        for (const id of ["s-revenue", "s-received", "s-tocome"]) assert.ok(new RegExp(`class="stat owner-only"><div class="stat-val" id="${id}"`).test(html), id);
        assert.ok(/id="clear-pending-btn"/.test(html) && /filter-btn owner-only" id="clear-pending-btn"/.test(html));
        assert.ok(/btn-sm owner-only[^`]*deleteSingle/.test(html));
        assert.ok(/body\.is-staff \.owner-only\{display:none!important;\}/.test(html));
    });
    await check("admin menu shows staff only their pages", async () => {
        const nav = fs.readFileSync(path.join(root, "javascript/admin-nav.js"), "utf8");
        assert.ok(/staff: \["\/admin\/orders"/.test(nav) && !/(staff|ops|marketing): \[[^\n]*analytics/.test(nav));
    });

    // ── Limits inside the pages staff can use ──
    // Tiny chainable fake: every query on a table resolves to that table's rows (filtered by eq/in).
    function fakeDb(tables, writes = []) {
        return () => ({
            from(t) {
                let rows = [...(tables[t] || [])], single = false;
                const q = {
                    select() { return q; }, order() { return q; }, limit() { return q; }, gte() { return q; }, lt() { return q; },
                    eq(k, v) { rows = rows.filter(r => r[k] === v); return q; },
                    in(k, vs) { rows = rows.filter(r => vs.includes(r[k])); return q; },
                    single() { single = true; return q; }, maybeSingle() { single = true; return q; },
                    update(v) { writes.push({ t, v }); return q; }, insert(v) { writes.push({ t, v }); return q; },
                    then(res, rej) { return Promise.resolve({ data: single ? rows[0] || null : rows, error: null }).then(res, rej); },
                };
                return q;
            },
            rpc() { return Promise.resolve({ error: null }); },
        });
    }
    const daysAgo = (d) => new Date(Date.now() - d * 864e5).toISOString();
    const ORDERS = [
        { id: "new", status: "delivered", created_at: daysAgo(3), guest_name: "A", razorpay_payment_id: "pay_1", ga_client_id: "g", wallet_earned_paise: 100, amount_paise: 100,
          amount_paid_paise: 100, discount_amount: 10, shipping_cost_paise: 50,
          items: [{ product_name: "Kit", quantity: 1, unit_paise: 100, amount_paise: 100, kit_components: [{ product_id: "pilates-ring", price: 5 }] }] },
        { id: "old", status: "delivered", created_at: daysAgo(60), guest_name: "B", amount_paise: 100 },
        { id: "old-toship", status: "cod_unpaid", created_at: daysAgo(45), guest_name: "C", amount_paise: 100 },
        { id: "old-transit", status: "shipped", created_at: daysAgo(40), guest_name: "D", amount_paise: 100 },
    ];
    const getOrders = async (token) => {
        global.FAKE_DB = fakeDb({ orders: ORDERS });
        const r = await fresh("admin-get-orders.js").handler({ headers: { "x-admin-token": token } });
        global.FAKE_DB = null;
        return JSON.parse(r.body).orders;
    };

    await check("owner still gets every order with every field", async () => {
        const o = await getOrders(owner.token);
        assert.deepStrictEqual(o.map(x => x.id), ["new", "old", "old-toship", "old-transit"]);
        assert.strictEqual(o[0].razorpay_payment_id, "pay_1"); assert.strictEqual(o[0].amount_paise, 100); assert.strictEqual(o[0].items[0].unit_paise, 100);
    });
    await check("staff get the last 30 days plus older orders still to ship / in transit, without payment, GA or coins fields", async () => {
        const o = await getOrders(staff.token);
        assert.deepStrictEqual(o.map(x => x.id), ["new", "old-toship", "old-transit"]);
        assert.ok(!("razorpay_payment_id" in o[0]) && !("ga_client_id" in o[0]) && !("wallet_earned_paise" in o[0]));
        assert.strictEqual(o[0].guest_name, "A");
        assert.ok(!("amount_paise" in o[0]) && !("amount_paid_paise" in o[0]) && !("discount_amount" in o[0]) && !("shipping_cost_paise" in o[0]), "no order prices");
        assert.deepStrictEqual(o[0].items, [{ product_name: "Kit", quantity: 1, kit_components: [{ product_id: "pilates-ring" }] }], "no item prices");
    });
    await check("staff can't cancel an order; they can still mark it shipped", async () => {
        const writes = [];
        global.FAKE_DB = fakeDb({ orders: [{ id: "o1", status: "paid", items: [], channel: "retail" }] }, writes);
        const h = fresh("update-order.js").handler;
        const ev = (t, status) => ({ httpMethod: "POST", headers: { "x-admin-token": t }, body: JSON.stringify({ order_id: "o1", status }) });
        const c = await h(ev(staff.token, "cancelled"));
        assert.strictEqual(c.statusCode, 403);
        assert.strictEqual(writes.length, 0);
        const s2 = await h(ev(staff.token, "shipped"));
        assert.strictEqual(s2.statusCode, 200, s2.body);
        global.FAKE_DB = null;
    });
    await check("events: staff see no revenue or amounts, only whether a booking was paid", async () => {
        global.FAKE_DB = fakeDb({
            events: [{ id: "e1", title: "Brunch", starts_at: daysAgo(-5) }],
            event_bookings: [{ id: "b1", event_id: "e1", qty: 1, amount_paise: 199900, status: "confirmed", razorpay_payment_id: "pay_x", created_at: daysAgo(1) },
                             { id: "b2", event_id: "e1", qty: 1, amount_paise: 0, status: "confirmed", created_at: daysAgo(1) }],
            event_leads: [],
        });
        const h = fresh("events-admin.js").handler;
        const call = async (t, body) => JSON.parse((await h({ httpMethod: "POST", headers: { "x-admin-token": t }, body: JSON.stringify(body) })).body);
        const ownList = await call(owner.token, { action: "list" });
        assert.strictEqual(ownList.events[0].stats.revenue, 1999);
        const stList = await call(staff.token, { action: "list" });
        assert.ok(!("revenue" in stList.events[0].stats));
        const stBk = await call(staff.token, { action: "bookings", event_id: "e1" });
        assert.deepStrictEqual(stBk.bookings.map(b => [b.id, b.paid, b.amount_paise, "razorpay_payment_id" in b]), [["b1", true, null, false], ["b2", false, null, false]]);
        global.FAKE_DB = null;
    });
    await check("events: staff can't refund a paid booking", async () => {
        global.FAKE_DB = fakeDb({ event_bookings: [{ id: "b1", event_id: "e1", amount_paise: 199900, status: "confirmed", razorpay_payment_id: "pay_x" }] });
        const r = await fresh("events-admin.js").handler({ httpMethod: "POST", headers: { "x-admin-token": staff.token }, body: JSON.stringify({ action: "cancel", booking_id: "b1" }) });
        assert.strictEqual(r.statusCode, 403);
        global.FAKE_DB = null;
    });
    await check("pages hide the cancel-order button, event revenue and refund buttons for staff", async () => {
        const o = fs.readFileSync(path.join(root, "admin/orders.html"), "utf8");
        assert.ok(/btn-outline owner-only[^`]*openCancel/.test(o));
        const e = fs.readFileSync(path.join(root, "admin/events.html"), "utf8");
        assert.ok(/<th class="hide-m owner-only">Revenue<\/th>/.test(e) && /stat owner-only"><b>\$\{revenue/.test(e) && /isPaid\(b\) \? " owner-only"/.test(e) && /applyRole\(\);\s*document\.getElementById\("lock"\)/.test(e));
    });
    await check("Delhivery preview for staff has no prices; booking takes the money fields from the order", async () => {
        const { _test } = fresh("delhivery-ship.js");
        const sh = _test.hidePrices({ name: "A", payment_mode: "COD", cod_amount: 999, total_amount: 999, products_desc: "Kit Rs 999",
            lines: [{ idx: 0, name: "Ring", unit: 999, kit: { name: "Kit", unit: 999, size: 1, what: "Pilates ring" } }] });
        assert.ok(!("cod_amount" in sh) && !("total_amount" in sh) && !("products_desc" in sh) && sh.is_cod);
        assert.ok(!("unit" in sh.lines[0]) && !("unit" in sh.lines[0].kit) && sh.lines[0].kit.what === "Pilates ring");
        const src = fs.readFileSync(fnPath("delhivery-ship.js"), "utf8");
        assert.ok(/if \(!owner\) \{ const d = defaultsFor\(order\); \["cod_amount", "total_amount", "products_desc", "payment_mode"\]/.test(src));
        const o = fs.readFileSync(path.join(root, "admin/orders.html"), "utf8");
        assert.ok(o.includes('<th class="owner-only">Amount</th>') && o.includes('<td class="amount owner-only">') && o.includes('detail-row owner-only"><span class="detail-key">Amount'));
        assert.ok(/modal-field span-2 owner-only"><label class="modal-label">Declared value/.test(o) && /span-6 owner-only"><label class="modal-label">Description on the label/.test(o));
    });
    console.log(`\n${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
