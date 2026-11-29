// End-to-end tests for the coins wallet: the real Netlify functions, run
// against a local PostgreSQL with the wallet migration (see run.sh).
// Razorpay, Resend, GA4, Meta and Delhivery are faked; nothing leaves the machine.
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("module");
const path = require("path");
const crypto = require("crypto");
const fs = require("fs");

const fake = require("./fake-supabase");
const { sql, USERS } = fake;

// ── fakes for outside services ─────────────────────────────────────────────
let razorpayFails = false;
let razorpayCalls = [];
class FakeRazorpay {
    constructor() { this.orders = { create: async (o) => {
        razorpayCalls.push(o);
        if (razorpayFails) throw new Error("razorpay down");
        return { id: "order_test_" + crypto.randomBytes(4).toString("hex"), amount: o.amount };
    } }; }
}
const realLoad = Module._load;
Module._load = function (request, ...rest) {
    if (request === "@supabase/supabase-js") return fake;
    if (request === "razorpay") return FakeRazorpay;
    return realLoad.call(this, request, ...rest);
};

let sent = [];          // emails sent through Resend
let delhivery = {};     // AWB -> status for the fake tracking API
global.fetch = async (url, opts = {}) => {
    url = String(url);
    if (url.startsWith("https://api.resend.com")) {
        sent.push(JSON.parse(opts.body));
        return { ok: true, status: 200, json: async () => ({ id: "email" }), text: async () => "" };
    }
    if (url.includes("/api/v1/packages/json/")) {
        const awbs = new URL(url).searchParams.get("waybill").split(",");
        return { ok: true, json: async () => ({ ShipmentData: awbs.filter(a => delhivery[a]).map(a => ({ Shipment: { AWB: a, Status: delhivery[a] } })) }) };
    }
    return { ok: true, status: 200, json: async () => ({}), text: async () => "" };
};

Object.assign(process.env, {
    SUPABASE_URL: "http://fake", SUPABASE_SERVICE_KEY: "fake", RESEND_API_KEY: "test",
    RAZORPAY_KEY_ID: "rzp_test", RAZORPAY_KEY_SECRET: "secret", ADMIN_PASSWORD: "admin-pass",
    CART_REMINDER_SECRET: "cron", DELHIVERY_TOKEN: "dl",
});
delete process.env.GOOGLE_SHEET_URL;

const fn = (name) => require(path.join(__dirname, "../../netlify/functions", name)).handler;
const createOrder = fn("create-order");
const verifyPayment = fn("verify-payment");
const updateOrder = fn("update-order");
const getWallet = fn("get-wallet");
const reminders = fn("send-wallet-expiry-reminders");
const delhiverySync = fn("delhivery-sync");
const wallet = require("../../netlify/functions/shared/wallet");

// ── helpers ────────────────────────────────────────────────────────────────
const ASHA = { id: "00000000-0000-0000-0000-00000000a5a1", email: "asha@example.com", user_metadata: { full_name: "Asha Rao" } };
const BEN = { id: "00000000-0000-0000-0000-00000000be01", email: "ben@example.com", user_metadata: {} };
USERS.set("tok-asha", ASHA);
USERS.set("tok-ben", BEN);

function reset() {
    sql(`delete from public.wallet_issues; delete from public.wallet_redemptions; delete from public.wallet_credit_lots;
         delete from public.orders; delete from public.inventory; delete from auth.users;
         insert into auth.users values ('${ASHA.id}'), ('${BEN.id}');
         insert into public.inventory (product_id, product_name, stock, sold, price_paise, early_bird_price_paise, color, sku)
         values ('yoga-mat-5mm', 'The Ritual Mat', 20, 0, 100000, 100000, 'Onyx Black', 'MAT-BLK-STD');`);
    sent = []; razorpayCalls = []; razorpayFails = false; delhivery = {};
}
const giveCoins = (user, rupees, days = 30) =>
    sql(`insert into public.wallet_credit_lots (user_id, amount_paise, source, expires_at) values ('${user.id}', ${rupees * 100}, 'manual', now() + interval '${days} days')`);
const balance = (user) => Number(sql(`select public.wallet_available('${user.id}')`));
const order = (id) => JSON.parse(sql(`select row_to_json(o) from public.orders o where id = '${id}'`));
const stock = () => Number(sql(`select stock from public.inventory where product_id = 'yoga-mat-5mm'`));
const adminToken = () => { const exp = String(Date.now() + 3600e3); return exp + "." + crypto.createHmac("sha256", "admin-pass").update(exp).digest("hex"); };

function checkout({ token, cod = false, coins = false, qty = 1, extra = {} } = {}) {
    const headers = { host: "localhost:8888" };
    if (token) headers.authorization = "Bearer " + token;
    return createOrder({
        httpMethod: "POST", headers,
        body: JSON.stringify({
            cart: [{ id: "yoga-mat-5mm", color: "Onyx Black", qty }],
            name: "Asha Rao", email: "asha@example.com", phone: "9876543210",
            address: "12 Lodhi Road, Block B", pincode: "110003", city: "Delhi", state: "Delhi",
            payment_method: cod ? "cod" : "online", use_wallet: coins || undefined, ...extra,
        }),
    }).then(r => ({ status: r.statusCode, body: JSON.parse(r.body) }));
}
function pay(rzOrderId) {
    const payment = "pay_" + crypto.randomBytes(4).toString("hex");
    const sig = crypto.createHmac("sha256", "secret").update(`${rzOrderId}|${payment}`).digest("hex");
    return verifyPayment({ httpMethod: "POST", headers: { host: "localhost" }, body: JSON.stringify({
        razorpay_order_id: rzOrderId, razorpay_payment_id: payment, razorpay_signature: sig,
        customer_email: "asha@example.com", customer_name: "Asha Rao",
    }) }).then(r => ({ status: r.statusCode, body: JSON.parse(r.body), payment }));
}
function setStatus(id, status) {
    return updateOrder({ httpMethod: "POST", headers: { "x-admin-token": adminToken() }, body: JSON.stringify({ order_id: id, status }) })
        .then(r => ({ status: r.statusCode, body: r.body }));
}
const subjects = () => sent.map(m => m.subject);

// ── tests ──────────────────────────────────────────────────────────────────
test("guest online order: unchanged flow, paid once even if verified twice", async () => {
    reset();
    const r = await checkout();
    assert.equal(r.status, 200);
    assert.equal(r.body.amount, 100000);
    assert.equal(r.body.wallet_redeemed_paise, 0);
    const o = order(r.body.internal_order_ids);
    assert.equal(o.status, "pending");
    assert.equal(o.user_id, null);
    assert.equal(o.guest_phone, "9876543210");
    const p = await pay(r.body.order_id);
    assert.equal(p.status, 200);
    assert.equal(order(o.id).status, "paid");
    assert.equal(stock(), 19);
    assert.deepEqual(subjects().sort(), ["Your order is confirmed ✦ The Ritual Co.", "🛒 New paid order — Asha Rao — ₹1,000"].sort());
    await pay(r.body.order_id);
    assert.equal(stock(), 19, "second verify must not take stock again");
    assert.equal(sent.length, 2, "second verify must not email again");
});

test("signed-in order keeps contact details for shipping", async () => {
    reset();
    const r = await checkout({ token: "tok-asha", extra: { user_id: ASHA.id } });
    const o = order(r.body.internal_order_ids);
    assert.equal(o.user_id, ASHA.id);
    assert.equal(o.guest_name, "Asha Rao");
    assert.equal(o.guest_phone, "9876543210");
});

test("coins on an online order: reserved, applied on payment, earned on delivery", async () => {
    reset(); giveCoins(ASHA, 40);
    const r = await checkout({ token: "tok-asha", coins: true });
    assert.equal(r.status, 200);
    assert.equal(r.body.amount, 96000);
    assert.equal(razorpayCalls[0].amount, 96000);
    assert.equal(r.body.wallet_redeemed_paise, 4000);
    const id = r.body.internal_order_ids;
    assert.equal(order(id).wallet_earn_base_paise, 96000);
    assert.equal(balance(ASHA), 0, "reserved while paying");
    assert.equal(sql(`select status from public.wallet_redemptions`), "reserved");

    await pay(r.body.order_id);
    assert.equal(sql(`select status from public.wallet_redemptions`), "applied");
    assert.equal(Number(sql(`select sum(consumed_paise) from public.wallet_credit_lots`)), 4000);
    const ownerMail = sent.find(m => m.subject.startsWith("🛒"));
    assert.match(ownerMail.html, /Coins used/);
    assert.match(sent.find(m => m.subject.startsWith("Your order")).html, /Coins used/);

    assert.equal((await setStatus(id, "shipped")).status, 200);
    assert.equal(balance(ASHA), 0, "nothing earned before delivery");
    sent = [];
    assert.equal((await setStatus(id, "delivered")).status, 200);
    assert.equal(balance(ASHA), 1900, "2% of ₹960 in whole rupees");
    assert.deepEqual(subjects(), ["You've earned coins ✦ The Ritual Co."]);
    assert.match(sent[0].html, /₹19/);
    assert.equal(sent[0].to, "asha@example.com");

    await setStatus(id, "delivered");
    assert.equal(balance(ASHA), 1900, "earned once");
    assert.equal(sent.length, 1, "coins email sent once");
});

test("replaying a checkout cannot spend the same coins twice", async () => {
    reset(); giveCoins(ASHA, 40);
    const first = await checkout({ token: "tok-asha", coins: true, extra: { wallet_reference: "same" } });
    assert.equal(first.body.wallet_redeemed_paise, 4000);
    await pay(first.body.order_id);
    const again = await checkout({ token: "tok-asha", coins: true, extra: { wallet_reference: "same" } });
    assert.equal(again.status, 409);
    assert.equal(Number(sql(`select count(*) from public.orders`)), 1);
    assert.equal(balance(ASHA), 0);
    // two at once
    reset(); giveCoins(ASHA, 40);
    const [a, b] = await Promise.all([checkout({ token: "tok-asha", coins: true }), checkout({ token: "tok-asha", coins: true })]);
    const got = [a, b].map(x => x.status === 200 ? x.body.wallet_redeemed_paise : 0).sort((x, y) => x - y);
    assert.deepEqual(got, [0, 4000]);
});

test("coins that cover the products: paid with coins, no COD fee, fulfilled", async () => {
    reset(); giveCoins(ASHA, 1500);
    const r = await checkout({ token: "tok-asha", coins: true, cod: true });
    assert.equal(r.status, 200);
    assert.equal(r.body.amount, 0);
    assert.equal(r.body.payment_method, "wallet");
    assert.equal(r.body.wallet_redeemed_paise, 100000, "no ₹99 COD fee taken from coins");
    assert.equal(razorpayCalls.length, 0);
    const o = order(r.body.internal_order_ids);
    assert.equal(o.status, "paid");
    assert.equal(o.payment_method, "wallet");
    assert.equal(o.wallet_earn_base_paise, 0, "nothing earned on coins");
    assert.equal(balance(ASHA), 50000);
    assert.equal(stock(), 19, "stock taken");
    const owner = sent.find(m => m.subject.startsWith("🛒"));
    assert.ok(owner, "owner told about the order");
    assert.match(owner.html, /Paid with coins/);
    assert.ok(sent.find(m => m.subject.startsWith("Your order is confirmed")), "customer confirmation sent");
});

test("coins on a COD order: taken at once, rest collected on delivery", async () => {
    reset(); giveCoins(ASHA, 40);
    const r = await checkout({ token: "tok-asha", coins: true, cod: true });
    assert.equal(r.body.amount, 100000 + 9900 - 4000);
    const o = order(r.body.internal_order_ids);
    assert.equal(o.status, "cod_unpaid");
    assert.equal(o.wallet_earn_base_paise, 96000);
    assert.equal(sql(`select status from public.wallet_redemptions`), "applied");
    assert.match(sent.find(m => m.subject.startsWith("Your COD")).html, /Coins used/);
    assert.match(sent.find(m => m.subject.includes("New COD order")).html, /Coins used/);

    // never delivered: coins come back, nothing earned
    await setStatus(o.id, "shipped");
    await setStatus(o.id, "rto");
    assert.equal(balance(ASHA), 4000);
    await setStatus(o.id, "returned");
    assert.equal(balance(ASHA), 4000);
});

test("delivered then returned: earned coins taken back, spent coins returned", async () => {
    reset(); giveCoins(ASHA, 40);
    const r = await checkout({ token: "tok-asha", coins: true });
    await pay(r.body.order_id);
    const id = r.body.internal_order_ids;
    await setStatus(id, "shipped"); await setStatus(id, "delivered");
    assert.equal(balance(ASHA), 1900);
    await setStatus(id, "rto");
    assert.equal(balance(ASHA), 4000, "earned ₹19 gone, ₹40 spent comes back");
    assert.equal(Number(sql(`select count(*) from public.wallet_issues`)), 0);
});

test("Delhivery sync marking delivered earns coins and emails once", async () => {
    reset();
    const r = await checkout({ token: "tok-asha" });
    await pay(r.body.order_id);
    const id = r.body.internal_order_ids;
    sql(`update public.orders set status = 'shipped', courier = 'Delhivery', tracking_number = 'AWB1' where id = '${id}'`);
    delhivery.AWB1 = { Status: "Delivered", StatusType: "DL", StatusDateTime: new Date().toISOString() };
    sent = [];
    const res = await delhiverySync({ httpMethod: "GET", headers: {}, queryStringParameters: { secret: "cron" } });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(order(id).status, "delivered");
    assert.equal(balance(ASHA), 2000);
    assert.equal(subjects().filter(s => s.startsWith("You've earned")).length, 1);
});

test("coins need a real session; the body can't pick the user", async () => {
    reset(); giveCoins(ASHA, 40);
    assert.equal((await checkout({ coins: true, extra: { user_id: ASHA.id } })).status, 401);
    assert.equal((await checkout({ token: "bad", coins: true })).status, 401);
    const r = await checkout({ token: "tok-ben", coins: true, extra: { user_id: ASHA.id } });
    assert.equal(r.status, 409, "Ben has no coins, and can't use Asha's");
    assert.equal(balance(ASHA), 4000);
    const spoof = await checkout({ extra: { user_id: ASHA.id } });
    assert.equal(order(spoof.body.internal_order_ids).user_id, null, "no session, no account link");
});

test("coins are released when the order can't be created", async () => {
    reset(); giveCoins(ASHA, 40);
    razorpayFails = true;
    const r = await checkout({ token: "tok-asha", coins: true });
    assert.equal(r.status, 500);
    assert.equal(balance(ASHA), 4000);
    razorpayFails = false;
    const g = await checkout({ token: "tok-asha", coins: true, extra: { gift: { recipient: "Mia", recipient_phone: "123" } } });
    assert.equal(g.status, 400);
    assert.equal(balance(ASHA), 4000);
    assert.equal(Number(sql(`select count(*) from public.wallet_redemptions where status = 'reserved'`)), 0);
});

test("get-wallet shows the spendable balance", async () => {
    reset(); giveCoins(ASHA, 25, 3); giveCoins(ASHA, 15, 40);
    assert.equal((await getWallet({ httpMethod: "GET", headers: {} })).statusCode, 401);
    const r = await getWallet({ httpMethod: "GET", headers: { authorization: "Bearer tok-asha" } });
    const w = JSON.parse(r.body);
    assert.equal(w.available_paise, 4000);
    assert.equal(w.expiring_soon_paise, 2500);
    assert.ok(w.expiring_soon_at);
});

test("expiry reminder: once, for coins they can spend", async () => {
    reset(); giveCoins(ASHA, 25, 5); giveCoins(BEN, 10, 30);
    const call = (q) => reminders({ httpMethod: "GET", queryStringParameters: { secret: "cron", ...q } }).then(r => JSON.parse(r.body));
    assert.equal((await reminders({ httpMethod: "GET", queryStringParameters: { secret: "no" } })).statusCode, 401);
    const dry = await call({ dry: "1" });
    assert.equal(dry.sent.length, 1);
    assert.equal(sent.length, 0);
    const run = await call({});
    assert.equal(run.sent.length, 1);
    assert.equal(run.sent[0].email, "asha@example.com");
    assert.equal(run.sent[0].coins_paise, 2500);
    assert.equal(sent.length, 1);
    assert.equal((await call({})).sent.length, 0, "not reminded twice");
});

test("checkout page and server agree on how coins apply", () => {
    const html = fs.readFileSync(path.join(__dirname, "../../checkout.html"), "utf8");
    const src = html.slice(html.indexOf("function planCoins("), html.indexOf("function getGoodsPaise("));
    const pagePlan = new Function(src + "; return planCoins;")();
    for (const goods of [0, 5000, 99900, 100000, 124950, 250000])
        for (const cod of [false, true])
            for (const avail of [0, 100, 4000, 99950, 100000, 100100, 109900, 500000])
                assert.deepEqual(pagePlan(goods, cod, avail), wallet.planCoins(goods, cod, avail), `goods ${goods} cod ${cod} coins ${avail}`);
    // online orders always leave at least ₹1 for Razorpay unless coins cover everything
    assert.deepEqual(wallet.planCoins(100000, false, 99950), { coins_paise: 99900, cod: false, cod_fee_paise: 0, payable_paise: 100, earn_paise: 0, paid_with_coins: false });
});
