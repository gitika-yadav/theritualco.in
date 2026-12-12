// Team logins: each person's own password → a token for their role (marketing / ops) and name;
// each function lets in only the roles that should reach it.
// Run: node tests/admin/team.test.js
const path = require("path");
const assert = require("assert");
const root = path.join(__dirname, "..", "..");
process.env.ADMIN_PASSWORD = "owner-pass-123";
process.env.STAFF_PASSWORD = "staff-pass-456";

// Tiny fake of the supabase-js query chain: every call returns the chain; awaiting it gives { data }.
const ROWS = { admin_users: [] };
function fakeDb() {
    return {
        from(table) {
            const q = { data: ROWS[table] || [], error: null };
            const chain = new Proxy(function () {}, {
                get(_, k) {
                    if (k === "then") return (res) => res(q);
                    if (k === "single" || k === "maybeSingle") return () => Promise.resolve({ data: q.data[0] || null, error: null });
                    return () => chain;
                },
            });
            return chain;
        },
        rpc() { throw new Error("reached the database"); },
    };
}
const Module = require("module");
const realLoad = Module._load;
Module._load = function (req, ...rest) {
    if (req === "@supabase/supabase-js") return { createClient: () => (global.FAKE_DB ? fakeDb() : new Proxy({}, { get() { throw new Error("reached the database"); } })) };
    return realLoad.call(this, req, ...rest);
};

const fnPath = (f) => path.join(root, "netlify/functions", f);
const load = (f) => require(fnPath(f));
const { hashPassword, checkPassword } = load("shared/admin-users.js");
const { adminRole, adminUser, hasArea, verifyOwnerToken, teamToken } = load("shared/verify-admin-token.js");

let n = 0;
async function check(name, fn) { await fn(); n++; console.log("ok -", name); }
const KASH = "11111111-2222-3333-4444-555555555555", OPS = "66666666-7777-8888-9999-000000000000";
const exp = String(Date.now() + 3600e3);
const mkt = teamToken(exp, "marketing", KASH, "Kashish");
const ops = teamToken(exp, "ops", OPS, "Office");
const call = (f, token, body, method = "POST") => load(f).handler({ httpMethod: method, headers: { "x-admin-token": token }, body: JSON.stringify(body || {}), queryStringParameters: {} });

(async () => {
    await check("passwords are stored as scrypt hashes and checked correctly", async () => {
        const h = hashPassword("kashish-secret-1");
        assert.ok(h.startsWith("scrypt$") && !h.includes("kashish"));
        assert.ok(checkPassword("kashish-secret-1", h));
        assert.ok(!checkPassword("kashish-secret-2", h));
    });

    await check("a team member's own password signs them in with their role and name", async () => {
        global.FAKE_DB = true;
        ROWS.admin_users = [{ id: KASH, name: "Kashish", role: "marketing", password_hash: hashPassword("kashish-secret-1") }];
        const r = await load("admin-auth.js").handler({ httpMethod: "POST", body: JSON.stringify({ password: "kashish-secret-1" }) });
        assert.strictEqual(r.statusCode, 200);
        const d = JSON.parse(r.body);
        assert.strictEqual(d.role, "marketing");
        assert.deepStrictEqual(adminUser(d.token), { role: "marketing", userId: KASH, name: "Kashish" });
        const bad = await load("admin-auth.js").handler({ httpMethod: "POST", body: JSON.stringify({ password: "nope-nope-nope" }) });
        assert.strictEqual(bad.statusCode, 401);
        global.FAKE_DB = false;
    });

    await check("tampering with a team token (role or name) breaks it", async () => {
        assert.strictEqual(adminRole(mkt.replace(".marketing.", ".ops.")), null);
        const p = mkt.split("."); p[3] = Buffer.from("Gitika").toString("base64url");
        assert.strictEqual(adminRole(p.join(".")), null);
        assert.strictEqual(adminRole(teamToken(String(Date.now() - 1), "ops", OPS, "x")), null);
        assert.ok(!verifyOwnerToken(mkt) && !verifyOwnerToken(ops));
    });

    await check("areas: marketing = events + marketing; ops = orders + inventory + events", async () => {
        assert.deepStrictEqual(["orders", "inventory", "events", "marketing"].map(a => hasArea(mkt, a)), [false, false, true, true]);
        assert.deepStrictEqual(["orders", "inventory", "events", "marketing"].map(a => hasArea(ops, a)), [true, true, true, false]);
    });

    await check("marketing is refused by orders, shipping, payments, inventory and stock functions", async () => {
        for (const f of ["admin-get-orders.js", "update-order.js", "delhivery-ship.js", "admin-check-payment.js", "admin-inventory.js", "admin-stock-log.js", "event-inventory.js"]) {
            const r = await call(f, mkt, { order_id: "x", status: "shipped", action: "list" }, f === "admin-get-orders.js" || f === "admin-inventory.js" ? "GET" : "POST");
            assert.strictEqual(r.statusCode, 401, f);
        }
    });

    await check("ops is refused by newsletter and outreach; both refused by owner pages and Team", async () => {
        assert.strictEqual((await call("queue-newsletter.js", ops, { subject: "a", headline: "b", body: "c", custom_emails: "a@b.co" })).statusCode, 401);
        assert.strictEqual((await call("outreach-data.js", ops, {}, "GET")).statusCode, 401);
        for (const t of [mkt, ops]) for (const f of ["admin-team.js", "admin-analytics.js", "admin-cash.js", "admin-customers.js"]) {
            assert.ok([401, 405].includes((await call(f, t, {}, "GET")).statusCode), f);
        }
    });

    await check("the shared staff password still works as before", async () => {
        const r = await load("admin-auth.js").handler({ httpMethod: "POST", body: JSON.stringify({ password: "staff-pass-456" }) });
        const t = JSON.parse(r.body).token;
        assert.strictEqual(adminRole(t), "staff");
        assert.ok(["orders", "inventory", "events", "marketing"].every(a => hasArea(t, a)));
    });

    console.log(`\n${n} checks passed`);
    process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
