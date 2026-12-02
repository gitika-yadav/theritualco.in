// GA4 item names/ids must be identical in the browser (cart.js) and the
// server-side purchase (shared/ga4-items.js), or GA splits one product into
// several rows and shows "0 purchased" for things that sold.
// Run: node tests/ga4/items.test.js
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const vm = require("vm");

const root = path.join(__dirname, "..", "..");
const server = require(path.join(root, "netlify/functions/shared/ga4-items.js"));
const ga4 = require(path.join(root, "netlify/functions/shared/ga4.js"));

// Load cart.js in a tiny browser stand-in and grab Cart.gaItem.
const store = {};
const win = {
    localStorage: { getItem: (k) => store[k] || null, setItem: (k, v) => { store[k] = v; }, removeItem: (k) => { delete store[k]; } },
    sessionStorage: { getItem: () => null, setItem() {} },
    dispatchEvent() {}, addEventListener() {},
};
win.window = win;
const ctx = vm.createContext(Object.assign(win, {
    CustomEvent: function () {}, document: { addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], readyState: "complete" },
    console, setTimeout, fetch: () => Promise.reject(new Error("offline")),
}));
vm.runInContext(fs.readFileSync(path.join(root, "javascript/cart.js"), "utf8"), ctx);
const browserGaItem = ctx.Cart.gaItem;

let n = 0;
function check(name, fn) { fn(); n++; console.log("ok -", name); }

check("browser map has the same products as the server map", () => {
    const src = fs.readFileSync(path.join(root, "javascript/cart.js"), "utf8");
    const block = src.slice(src.indexOf("const GA_ITEMS = {"), src.indexOf("};", src.indexOf("const GA_ITEMS = {")) + 2);
    const browserMap = vm.runInNewContext("(" + block.replace("const GA_ITEMS = ", "") .replace(/;$/, "") + ")");
    assert.deepStrictEqual(JSON.parse(JSON.stringify(browserMap)), server.GA_ITEMS);
});

check("browser and server build the same item for every product", () => {
    for (const id of Object.keys(server.GA_ITEMS)) {
        const line = { id, name: "whatever the page called it", color: "cream", price: 999, qty: 2 };
        assert.deepStrictEqual(JSON.parse(JSON.stringify(browserGaItem(line))), JSON.parse(JSON.stringify(server.gaItem(line))), id);
    }
});

check("add_to_cart for Cuffs and the purchase of Cuffs report the same row", () => {
    const cartItem = browserGaItem({ id: "ankle-weights-2lb", name: "The Ritual Cuffs", weight: "2lb", color: "pink", price: 3499 }, 1);
    const [purchased] = ga4.items({ items: [{ product_id: "ankle-weights-2lb", product_name: "The Ritual Cuffs", color: "Pink", weight: "2lb", unit_paise: 349900, quantity: 1 }] });
    assert.strictEqual(purchased.item_id, cartItem.item_id);
    assert.strictEqual(purchased.item_name, cartItem.item_name);
    assert.strictEqual(purchased.item_variant, "Strawberry Milk / 2lb");
});

check("capsule dumbbells: order rows capsule-1kg / capsule-2kg roll up to the product page id", () => {
    const out = ga4.items({ items: [
        { product_id: "capsule-1kg", product_name: "Capsule Dumbbells 1kg", color: "Coffee", unit_paise: 249900, quantity: 1 },
        { product_id: "capsule-2kg", product_name: "Capsule Dumbbells 2kg", color: "Black", unit_paise: 299900, quantity: 1 },
    ] });
    assert.deepStrictEqual(out.map((i) => [i.item_id, i.item_name, i.item_variant]), [
        ["capsule-dumbbell", "Capsule Dumbbells", "Oat Latte / 1 KG"],
        ["capsule-dumbbell", "Capsule Dumbbells", "Onyx Black / 2 KG"],
    ]);
});

check("pre-order kits keep the plain kit name and the Kit category", () => {
    const [kit] = ga4.items({ items: [{ product_id: "pilates-complete-kit", product_name: "Pilates Complete Kit (Pre-order — ships December)", is_kit: true, color: "Coffee", weight: "2 KG", unit_paise: 1269900, quantity: 1 }] });
    assert.strictEqual(kit.item_name, "Pilates Complete Kit");
    assert.strictEqual(kit.item_category, "Kit");
    assert.strictEqual(kit.price, 12699);
});

check("unknown products fall back to their own id and name", () => {
    const [x] = ga4.items({ items: [{ product_id: "weighted-ring-1", product_name: "Weighted Ring 1", unit_paise: 200000, quantity: 5 }] });
    assert.deepStrictEqual([x.item_id, x.item_name, x.quantity], ["weighted-ring-1", "Weighted Ring 1", 5]);
});

check("every product page's view_item uses the shared id and name", () => {
    const dir = path.join(root, "products");
    for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".html"))) {
        const html = fs.readFileSync(path.join(dir, f), "utf8");
        const m = html.match(/'view_item'[\s\S]*?item_id:\s*'([^']+)'[\s\S]*?item_name:\s*'([^']+)'/);
        if (!m) continue;
        const known = server.GA_ITEMS[m[1]];
        assert.ok(known, `${f}: unknown item_id ${m[1]}`);
        assert.strictEqual(m[2], known[1], `${f}: item_name`);
    }
});

console.log(`\n${n} checks passed`);
