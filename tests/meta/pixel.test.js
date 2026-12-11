// meta-pixel.js: the Pixel is initialised with hashed matching data BEFORE the
// first PageView, every event waits for that, the click id is kept from
// ?fbclid=, and page/product views make no server (Netlify function) calls.
// Run: node tests/meta/pixel.test.js
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const nodeCrypto = require("crypto");
const { JSDOM } = require("jsdom");

const root = path.join(__dirname, "..", "..");
const code = fs.readFileSync(path.join(root, "javascript/meta-pixel.js"), "utf8");
const sha = (v) => nodeCrypto.createHash("sha256").update(v).digest("hex");
let n = 0;
async function check(name, fn) { await fn(); n++; console.log("ok -", name); }
const tick = () => new Promise((r) => setTimeout(r, 30));

function page(url, { stored, html } = {}) {
    const dom = new JSDOM(`<!doctype html><head><script></script></head><body>${html || ""}</body>`, { url, runScripts: "outside-only" });
    const w = dom.window;
    Object.defineProperty(w, "crypto", { value: nodeCrypto.webcrypto });
    w.TextEncoder = TextEncoder;
    w.Blob = class { constructor(parts) { this.s = parts.join(""); } };
    const beacons = [];
    w.navigator.sendBeacon = (u, blob) => { beacons.push(blob); return true; };
    if (stored) w.localStorage.setItem("trc_am", JSON.stringify(stored));
    w.eval(code);
    const calls = () => w.fbq.queue.map((a) => Array.from(a));
    const sent = async () => beacons.map((b) => JSON.parse(b.s));
    return { w, calls, sent };
}

(async () => {
    await check("init carries visitor id + country, and comes before PageView", async () => {
        const { calls } = page("https://theritualco.in/");
        await tick();
        const c = calls();
        const init = c.findIndex((x) => x[0] === "init");
        const pv = c.findIndex((x) => x[0] === "track" && x[1] === "PageView");
        assert.ok(init > -1 && pv > init, JSON.stringify(c));
        assert.match(c[init][2].external_id, /^[0-9a-f]{64}$/);
        assert.strictEqual(c[init][2].country, sha("in"));
        assert.ok(c[pv][3] && /^PageView_/.test(c[pv][3].eventID), "PageView has an event id");
        assert.strictEqual(c.filter((x) => x[1] === "PageView").length, 1, "one PageView");
    });

    await check("a known shopper's stored email/phone hashes go into init", async () => {
        const { calls } = page("https://theritualco.in/products/the-ritual-mat", { stored: { em: sha("a@b.com"), ph: sha("919876543210") } });
        await tick();
        const init = calls().find((x) => x[0] === "init");
        assert.strictEqual(init[2].em, sha("a@b.com"));
        assert.strictEqual(init[2].ph, sha("919876543210"));
    });

    await check("ad visitor: _fbc built from fbclid and used on later server events", async () => {
        const { w, sent } = page("https://theritualco.in/products/the-ritual-cuffs?fbclid=AbC123&utm_source=ig");
        assert.match(w.document.cookie, /_fbc=fb\.1\.\d+\.AbC123/);
        w.trackMeta("AddToCart", { content_ids: ["ankle-weights-2lb"], value: 3499, currency: "INR" });
        await tick();
        const atc = (await sent()).find((x) => x.event === "AddToCart");
        assert.match(atc.fbc, /^fb\.1\.\d+\.AbC123$/);
        assert.match(atc.user.external_id, /^[0-9a-f]{64}$/);
    });

    await check("page views and product views make no server calls", async () => {
        const { w, calls, sent } = page("https://theritualco.in/products/the-ritual-ring?fbclid=x1");
        w.trackMeta("ViewContent", { content_ids: ["pilates-ring"], value: 1499, currency: "INR" });
        assert.ok(!calls().some((x) => x[1] === "ViewContent"), "not sent before init");
        await tick();
        const init = calls().findIndex((x) => x[0] === "init");
        assert.ok(calls().findIndex((x) => x[1] === "ViewContent") > init, "ViewContent after init");
        assert.ok(calls().findIndex((x) => x[1] === "PageView") > init, "PageView after init");
        assert.strictEqual((await sent()).length, 0);
    });

    await check("staff mode sends nothing", async () => {
        const dom = new JSDOM("<!doctype html><head><script></script></head><body></body>", { url: "https://theritualco.in/?staff=on", runScripts: "outside-only" });
        dom.window.eval(code);
        await tick();
        assert.ok(!dom.window.fbq || !dom.window.fbq.queue);
    });

    await check("staff mode marks GA traffic internal and still drops ecommerce events", async () => {
        const dom = new JSDOM("<!doctype html><head><script></script></head><body></body>", { url: "https://theritualco.in/?staff=on", runScripts: "outside-only" });
        const calls = [];
        dom.window.gtag = function () { calls.push(Array.from(arguments)); };
        dom.window.eval(code);
        dom.window.gtag("event", "add_to_cart", {});
        dom.window.gtag("event", "page_view", {});
        assert.strictEqual(JSON.stringify(calls[0]), JSON.stringify(["set", { traffic_type: "internal" }]));
        assert.ok(!calls.some((c) => c[1] === "add_to_cart"));
        assert.ok(calls.some((c) => c[1] === "page_view"));
    });

    await check("checkout page: InitiateCheckout when it opens, AddPaymentInfo on Place order", async () => {
        const html = fs.readFileSync(path.join(root, "checkout.html"), "utf8");
        const open = html.indexOf("trackMeta('InitiateCheckout'"), submit = html.indexOf("trackMeta('AddPaymentInfo'");
        assert.ok(open > -1 && submit > open, "both events present, opening one first");
        assert.ok(html.lastIndexOf("trackMeta('InitiateCheckout'") === open, "InitiateCheckout fires in one place only");
        assert.ok(html.slice(open - 200, open).includes("bcSeen"), "once per cart, like GA begin_checkout");
    });

    await check("admin pages switch a signed-in browser to staff mode", async () => {
        const src = fs.readFileSync(path.join(root, "javascript/admin-nav.js"), "utf8");
        const dom = new JSDOM("<!doctype html><body></body>", { url: "https://theritualco.in/admin/orders", runScripts: "outside-only" });
        const w = dom.window;
        const block = src.slice(0, src.indexOf("})();") + 5);
        w.eval(block);
        assert.ok(!/trc_staff=1/.test(w.document.cookie), "not before signing in");
        w.sessionStorage.setItem("rc_admin_token", "1.x");
        w.eval(block);
        assert.ok(/trc_staff=1/.test(w.document.cookie));
        w.close();
    });

    await check("no page still has its own inline Pixel PageView", async () => {
        const { execSync } = require("child_process");
        const out = execSync("grep -rl \"fbq('track', 'PageView')\" --include=*.html . | grep -v node_modules || true", { cwd: root, encoding: "utf8" }).trim();
        assert.strictEqual(out, "");
    });

    console.log(`\n${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
