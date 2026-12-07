// Socks page: GA4 view_item reports the pack on screen (The Trio by default, The Solo with
// ?pack=solo), once per pack. Cart: the credit card EMI line shows only from ₹5,000.
// Run: node tests/ga4/socks-emi.test.js
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");
const { JSDOM } = require("jsdom");

const root = path.join(__dirname, "..", "..");
let n = 0;
function check(name, fn) { fn(); n++; console.log("ok -", name); }

// ── Socks page ──
const html = fs.readFileSync(path.join(root, "products/the-ritual-socks.html"), "utf8");
const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const pageScripts = inline.filter((s) => /TRIO_PRICE\s*=|sendSockView/.test(s));

function socksPage(url) {
    const body = html.replace(/^[\s\S]*?<body[^>]*>/, "").replace(/<\/body>[\s\S]*$/, "").replace(/<script[\s\S]*?<\/script>/g, "");
    const dom = new JSDOM(`<!doctype html><body>${body}</body>`, { url, runScripts: "outside-only" });
    const w = dom.window;
    const events = [];
    w.gtag = (type, name, params) => { if (type === "event") events.push({ name, params }); };
    w.getCurrentPrice = () => 699;
    w.switchProductImage = () => {};
    pageScripts.forEach((s) => w.eval(s));
    return { w, views: () => events.filter((e) => e.name === "view_item").map((e) => e.params.items[0].item_id) };
}

check("opens on The Trio and reports a Trio view", () => {
    const p = socksPage("https://theritualco.in/products/the-ritual-socks");
    assert.deepStrictEqual(p.views(), ["grip-socks-trio"]);
});

check("?pack=solo reports a Solo view", () => {
    const p = socksPage("https://theritualco.in/products/the-ritual-socks?pack=solo");
    assert.deepStrictEqual(p.views(), ["grip-socks"]);
});

check("switching pack reports the other pack once, not again on repeat clicks", () => {
    const p = socksPage("https://theritualco.in/products/the-ritual-socks");
    const solo = p.w.document.querySelector('.weight-option[data-pack="single"]');
    const trio = p.w.document.querySelector('.weight-option[data-pack="trio"]');
    solo.click(); solo.click(); trio.click();
    assert.deepStrictEqual(p.views(), ["grip-socks-trio", "grip-socks"]);
});

// ── Cart EMI line ──
const ctx = {
    document: { addEventListener() {}, getElementById() { return null; }, querySelector() { return null; } },
    localStorage: { getItem() { return null; }, setItem() {} },
    addEventListener() {}, dispatchEvent() {}, CustomEvent: function () {}, console,
};
ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(root, "javascript/cart.js"), "utf8"), ctx);
const cart = (items) => ({ items });

check("EMI line shows for a ₹12,199 kit", () => {
    assert.ok(ctx.cartTrustHTML(cart([{ name: "Pilates Complete Kit", price: 12199, qty: 1 }])).includes("credit card EMI"));
});
check("EMI line shows at exactly ₹5,000 (2 × ₹2,500)", () => {
    assert.ok(ctx.cartTrustHTML(cart([{ name: "Ring", price: 2500, qty: 2 }])).includes("credit card EMI"));
});
check("no EMI line under ₹5,000, and empty carts still render", () => {
    assert.ok(!ctx.cartTrustHTML(cart([{ name: "Ball", price: 999, qty: 2 }])).includes("EMI"));
    assert.strictEqual(typeof ctx.cartTrustHTML(null), "string");
});
check("EMI copy names no bank that is not switched on, and promises no 'no-cost' EMI", () => {
    const t = ctx.EMI_NOTE.text + fs.readFileSync(path.join(root, "products/pilates-complete-kit.html"), "utf8").match(/emi-note">([^<]*)/)[1];
    assert.ok(!/HDFC|SBI|no.cost|pay later|interest.free/i.test(t));
});

console.log(`\n${n} checks passed`);
