// meta-pixel.js: the Pixel is initialised with hashed matching data BEFORE the
// first PageView, every event waits for that, the click id is kept from
// ?fbclid=, and server copies go out for ViewContent (always) and PageView
// (Meta ad visitors only). Run: node tests/meta/pixel.test.js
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

    await check("ad visitor: _fbc built from fbclid, PageView copied to the server", async () => {
        const { w, sent } = page("https://theritualco.in/products/the-ritual-cuffs?fbclid=AbC123&utm_source=ig");
        assert.match(w.document.cookie, /_fbc=fb\.1\.\d+\.AbC123/);
        await tick();
        const s = await sent();
        const pv = s.find((x) => x.event === "PageView");
        assert.ok(pv, "server PageView");
        assert.match(pv.fbc, /^fb\.1\.\d+\.AbC123$/);
        assert.match(pv.user.external_id, /^[0-9a-f]{64}$/);
    });

    await check("organic visitor: no server PageView", async () => {
        const { sent } = page("https://theritualco.in/about");
        await tick();
        assert.strictEqual((await sent()).filter((x) => x.event === "PageView").length, 0);
    });

    await check("ViewContent waits for init and is copied to the server with the same id", async () => {
        const { w, calls, sent } = page("https://theritualco.in/products/the-ritual-ring");
        w.trackMeta("ViewContent", { content_ids: ["pilates-ring"], value: 1499, currency: "INR" });
        assert.ok(!calls().some((x) => x[1] === "ViewContent"), "not sent before init");
        await tick();
        const vc = calls().find((x) => x[1] === "ViewContent");
        const init = calls().findIndex((x) => x[0] === "init");
        assert.ok(calls().findIndex((x) => x[1] === "ViewContent") > init);
        const srv = (await sent()).find((x) => x.event === "ViewContent");
        assert.strictEqual(srv.event_id, vc[3].eventID);
        assert.deepStrictEqual(srv.params.content_ids, ["pilates-ring"]);
    });

    await check("staff mode sends nothing", async () => {
        const dom = new JSDOM("<!doctype html><head><script></script></head><body></body>", { url: "https://theritualco.in/?staff=on", runScripts: "outside-only" });
        dom.window.eval(code);
        await tick();
        assert.ok(!dom.window.fbq || !dom.window.fbq.queue);
    });

    await check("no page still has its own inline Pixel PageView", async () => {
        const { execSync } = require("child_process");
        const out = execSync("grep -rl \"fbq('track', 'PageView')\" --include=*.html . | grep -v node_modules || true", { cwd: root, encoding: "utf8" }).trim();
        assert.strictEqual(out, "");
    });

    console.log(`\n${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
