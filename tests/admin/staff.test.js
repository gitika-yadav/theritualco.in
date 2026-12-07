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
    if (req === "@supabase/supabase-js") return { createClient: () => new Proxy({}, { get() { throw new Error("reached the database"); } }) };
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
        assert.ok(/STAFF_PAGES = \["\/admin\/orders"/.test(nav) && !/STAFF_PAGES[^\n]*analytics/.test(nav));
    });
    console.log(`\n${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
