// Paid Meta clicks must reach GA as one source ("meta / paid"), with the app kept
// in utm_source_platform. Run: node tests/ga4/utm.test.js
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { execSync } = require("child_process");
const { JSDOM } = require("jsdom");

const root = path.join(__dirname, "..", "..");
const code = fs.readFileSync(path.join(root, "javascript/utm-normalize.js"), "utf8");
let n = 0;
function check(name, fn) { fn(); n++; console.log("ok -", name); }

function landed(url) {
    const dom = new JSDOM("<!doctype html><p>x</p>", { url, runScripts: "outside-only" });
    dom.window.eval(code);
    return new URL(dom.window.location.href);
}

check("Meta's own ig/fb/an/wa tags become meta, app kept as platform", () => {
    for (const app of ["ig", "fb", "an", "wa", "msg", "threads"]) {
        const u = landed(`https://theritualco.in/products/the-ritual-cuffs?utm_source=${app}&utm_medium=paid&utm_id=1&utm_content=120259550165860746&utm_term=120259550165890746&fbclid=abc#reviews`);
        assert.strictEqual(u.searchParams.get("utm_source"), "meta", app);
        assert.strictEqual(u.searchParams.get("utm_source_platform"), app);
        assert.strictEqual(u.searchParams.get("utm_medium"), "paid");
        assert.strictEqual(u.searchParams.get("utm_content"), "120259550165860746");
        assert.strictEqual(u.searchParams.get("utm_term"), "120259550165890746");
        assert.strictEqual(u.searchParams.get("fbclid"), "abc");
        assert.strictEqual(u.hash, "#reviews");
        assert.strictEqual(u.pathname, "/products/the-ritual-cuffs");
    }
});

check("links already tagged meta are left alone", () => {
    const u = landed("https://theritualco.in/?utm_source=meta&utm_medium=paid&utm_content=collab_main");
    assert.strictEqual(u.search, "?utm_source=meta&utm_medium=paid&utm_content=collab_main");
});

check("organic Instagram, email and Google traffic are untouched", () => {
    for (const q of ["?utm_source=ig&utm_medium=social", "?utm_source=email&utm_medium=reminder&utm_campaign=abandoned_cart", "?gclid=x", ""]) {
        const u = landed("https://theritualco.in/cart.html" + q);
        assert.strictEqual(u.search, q, q);
    }
});

check("every page loads the normaliser before Google Analytics", () => {
    const files = execSync("grep -rl 'G-D366Q7R3XB' --include=*.html . | grep -v node_modules", { cwd: root, encoding: "utf8" }).trim().split("\n");
    for (const f of files) {
        const html = fs.readFileSync(path.join(root, f), "utf8");
        const a = html.indexOf("/javascript/utm-normalize.js");
        const b = html.indexOf("googletagmanager.com/gtag/js?id=G-D366Q7R3XB");
        assert.ok(a > -1 && a < b, f);
        assert.ok(!/<script[^>]*(async|defer)[^>]*utm-normalize/.test(html), `${f}: must not be async`);
    }
});

console.log(`\n${n} checks passed`);
