// Cancelling an order before it ships (admin orders page → update-order),
// against a local PostgreSQL with the wallet + cancel migrations (see run.sh).
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("module");
const path = require("path");
const crypto = require("crypto");

const fake = require("./fake-supabase");
const { sql, USERS } = fake;

const realLoad = Module._load;
Module._load = function (request, ...rest) {
    if (request === "@supabase/supabase-js") return fake;
    return realLoad.call(this, request, ...rest);
};

let sent = [];
let delhiveryCalls = [];
let delhiveryAnswer = { status: true, remark: "Shipment has been cancelled." };
global.fetch = async (url, opts = {}) => {
    url = String(url);
    if (url.startsWith("https://api.resend.com")) {
        sent.push(JSON.parse(opts.body));
        return { ok: true, status: 200, json: async () => ({ id: "e" }), text: async () => "" };
    }
    if (url.includes("/api/p/edit")) {
        delhiveryCalls.push(JSON.parse(opts.body));
        return { ok: true, status: 200, text: async () => JSON.stringify(delhiveryAnswer) };
    }
    return { ok: true, status: 200, json: async () => ({}), text: async () => "" };
};

Object.assign(process.env, { SUPABASE_URL: "x", SUPABASE_SERVICE_KEY: "x", RESEND_API_KEY: "t", ADMIN_PASSWORD: "admin-pass", DELHIVERY_TOKEN: "dl" });
const updateOrder = require(path.join(__dirname, "../../netlify/functions/update-order")).handler;

const ASHA = { id: "00000000-0000-0000-0000-00000000a5a1", email: "asha@example.com", user_metadata: {} };
USERS.set("tok-asha", ASHA);

const token = () => { const exp = String(Date.now() + 3600e3); return exp + "." + crypto.createHmac("sha256", "admin-pass").update(exp).digest("hex"); };
const call = (body) => updateOrder({ httpMethod: "POST", headers: { "x-admin-token": token() }, body: JSON.stringify(body) })
    .then(r => ({ status: r.statusCode, body: (() => { try { return JSON.parse(r.body); } catch { return r.body; } })() }));
const stock = (id, color) => Number(sql(`select stock from public.inventory where product_id = '${id}' and color = '${color}'`));
const order = (id) => JSON.parse(sql(`select row_to_json(o) from public.orders o where id = '${id}'`));
const coins = () => Number(sql(`select public.wallet_available('${ASHA.id}')`));

function reset() {
    sql(`delete from public.wallet_issues; delete from public.wallet_redemptions; delete from public.wallet_credit_lots;
         delete from public.orders; delete from public.inventory; delete from public.event_inventory; delete from auth.users;
         insert into auth.users values ('${ASHA.id}');
         insert into public.inventory (product_id, product_name, stock, sold, price_paise, color) values
           ('yoga-mat-5mm', 'Mat', 10, 5, 499900, 'Pink'), ('yoga-belt', 'Belt', 10, 5, 49900, 'Cream'),
           ('yoga-block', 'Block', 10, 5, 99900, 'Pink'), ('pilates-ring', 'Ring', 0, 5, 149900, 'Black');`);
    sent = []; delhiveryCalls = []; delhiveryAnswer = { status: true, remark: "Shipment has been cancelled." };
}
const KIT = { product_id: "yoga-essentials-kit", product_name: "Yoga Essentials Kit", color: "Pink", quantity: 1, is_kit: true, unit_paise: 579900,
    kit_components: [{ product_id: "yoga-mat-5mm", color: "Pink", quantity: 1 }, { product_id: "yoga-belt", color: "Cream", quantity: 1 }, { product_id: "yoga-block", color: "Pink", quantity: 1 }] };
const PREORDER_RING = { product_id: "pilates-ring", product_name: "The Ritual Ring (Pre-order)", color: "Black", quantity: 1, is_preorder: true, unit_paise: 149900 };
function place(fields) {
    const f = { status: "paid", payment_method: "online", guest_name: "Asha Rao", guest_email: "asha@example.com", amount_paise: 579900, items: [KIT], ...fields };
    const cols = Object.keys(f);
    return sql(`insert into public.orders (${cols.join(",")}) select ${cols.join(",")} from json_populate_record(null::public.orders, '${JSON.stringify(f).replace(/'/g, "''")}') returning id`).split("\n")[0];
}

test("cancel a paid order: restocks the kit's pieces, records why, emails the customer", async () => {
    reset();
    const id = place({});
    const r = await call({ order_id: id, status: "cancelled", reason: "Customer asked to cancel", notify: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const o = order(id);
    assert.equal(o.status, "cancelled");
    assert.equal(o.cancel_reason, "Customer asked to cancel");
    assert.ok(o.cancelled_at && o.restocked_at);
    assert.equal(stock("yoga-mat-5mm", "Pink"), 11);
    assert.equal(stock("yoga-belt", "Cream"), 11);
    assert.equal(stock("yoga-block", "Pink"), 11);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].subject, "Your order has been cancelled — The Ritual Co.");
    assert.match(sent[0].html, /refund is on its way/);
    assert.equal(r.body.emailed, true);
    assert.equal(delhiveryCalls.length, 0, "no booking, nothing to cancel at Delhivery");
});

test("no email unless asked; COD email doesn't mention a refund", async () => {
    reset();
    const quiet = place({ status: "cod_unpaid", payment_method: "cod" });
    await call({ order_id: quiet, status: "cancelled", reason: "Duplicate order", notify: false });
    assert.equal(sent.length, 0);
    const told = place({ status: "cod_unpaid", payment_method: "cod" });
    await call({ order_id: told, status: "cancelled", reason: "COD not confirmed", notify: true });
    assert.equal(sent.length, 1);
    assert.doesNotMatch(sent[0].html, /refund/);
});

test("pre-order items are not restocked (they never took stock)", async () => {
    reset();
    const id = place({ items: [PREORDER_RING], amount_paise: 149900 });
    const r = await call({ order_id: id, status: "cancelled", reason: "Out of stock" });
    assert.equal(r.status, 200);
    assert.equal(stock("pilates-ring", "Black"), 0);
});

test("a booked Delhivery shipment is cancelled first, every box", async () => {
    reset();
    const id = place({ courier: "Delhivery", tracking_number: "AWB1", shipment_boxes: ["AWB1", "AWB2"] });
    const r = await call({ order_id: id, status: "cancelled", reason: "Customer asked to cancel" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(delhiveryCalls.map(c => c.waybill), ["AWB1", "AWB2"]);
    assert.ok(delhiveryCalls.every(c => c.cancellation === "true"));
    assert.deepEqual(r.body.courier_cancelled, ["AWB1", "AWB2"]);
    assert.equal(order(id).status, "cancelled");
});

test("if Delhivery refuses, the order is left untouched", async () => {
    reset();
    delhiveryAnswer = { status: false, error: "Shipment cannot be cancelled after pickup" };
    const id = place({ courier: "Delhivery", tracking_number: "AWB9" });
    const r = await call({ order_id: id, status: "cancelled", reason: "Customer asked to cancel", notify: true });
    assert.equal(r.status, 502);
    assert.match(r.body.error, /AWB9/);
    const o = order(id);
    assert.equal(o.status, "paid");
    assert.equal(o.restocked_at, null);
    assert.equal(stock("yoga-mat-5mm", "Pink"), 10);
    assert.equal(sent.length, 0);
});

test("shipped or delivered orders can't be cancelled", async () => {
    reset();
    for (const st of ["shipped", "delivered", "rto", "returned", "pending"]) {
        const id = place({ status: st });
        const r = await call({ order_id: id, status: "cancelled" });
        assert.equal(r.status, 400, st);
        assert.equal(order(id).status, st);
    }
});

test("coins spent on a cancelled order go back to the customer", async () => {
    reset();
    sql(`insert into public.wallet_credit_lots (user_id, amount_paise, source, expires_at) values ('${ASHA.id}', 4000, 'manual', now() + interval '30 days')`);
    const red = sql(`select redemption_id from public.wallet_redeem('${ASHA.id}', 4000)`);
    const id = place({ user_id: ASHA.id, status: "cod_unpaid", payment_method: "cod", wallet_redemption_id: red, wallet_redeemed_paise: 4000 });
    assert.equal(coins(), 0, "coins taken when the COD order was placed");
    const r = await call({ order_id: id, status: "cancelled", reason: "Customer asked to cancel", notify: true });
    assert.equal(r.status, 200);
    assert.equal(coins(), 4000);
    assert.match(sent[0].html, /coins you used are back/);
    assert.equal(Number(sql(`select count(*) from public.wallet_issues`)), 0);
});

test("event-stock order goes back to the event pool, website stock untouched", async () => {
    reset();
    const ev = sql(`insert into public.event_inventory (event_name, product_id, product_name, color, qty_leased) values ('Aqua', 'yoga-mat-5mm', 'Mat', 'Pink', 4) returning id`).split("\n")[0];
    const id = place({ status: "gifted", payment_method: "event_stock", amount_paise: 0,
        items: [{ product_id: "yoga-mat-5mm", product_name: "Mat", color: "Pink", quantity: 4, event_inventory_id: ev }] });
    const r = await call({ order_id: id, status: "cancelled", reason: "Other", notify: true });
    assert.equal(r.status, 200);
    const row = JSON.parse(sql(`select row_to_json(e) from public.event_inventory e where id = '${ev}'`));
    assert.equal(row.status, "returned");
    assert.equal(row.qty_returned, 4);
    assert.equal(row.return_note, "Order cancelled before shipping");
    assert.equal(stock("yoga-mat-5mm", "Pink"), 10);
    assert.equal(sent.length, 0, "event stock never emails");
});
