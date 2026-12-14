// Delhivery boxes: kits ordered ×N split into one set of pieces per kit, so a
// packer can send each kit in its own box ("Kit / unit") or bundle the same
// piece from every kit together ("Item", for B2B).
// Run: node tests/admin/ship-boxes.test.js
const fs = require("fs"), path = require("path"), assert = require("assert"), Module = require("module");
const realResolve = Module._resolveFilename;
Module._resolveFilename = function (req, ...rest) {
    if (req === "@supabase/supabase-js") return "supabase-stub";
    return realResolve.call(this, req, ...rest);
};
require.cache["supabase-stub"] = { id: "supabase-stub", filename: "supabase-stub", loaded: true, exports: { createClient: () => ({}) } };
const { _test: t } = require("../../netlify/functions/delhivery-ship.js");

const order = { items: [
    { product_id: "pilates-complete-kit", product_name: "Pilates Complete Kit", color: "Coffee", quantity: 3, unit_paise: 1299900,
      kit_components: [{ product_id: "pilates-ring" }, { product_id: "pilates-ball" }, { product_id: "yoga-block" }] },
    { product_id: "pilates-ring", product_name: "The Ritual Ring", color: "Pink", quantity: 2, unit_paise: 149900 },
] };
const L = t.orderLines(order);
assert.strictEqual(L.length, 3 * 3 + 2, "one line per piece per kit copy, one per extra unit");
assert.ok(L.every((x, i) => x.idx === i && x.qty === 1), "every line is a single unit");
assert.deepStrictEqual([...new Set(L.filter(x => x.item === 0).map(x => x.set))], ["0.0", "0.1", "0.2"]);
const kitTotal = L.filter(x => x.set === "0.1").reduce((n, x) => n + x.unit, 0);
assert.strictEqual(kitTotal, 12999, "each kit copy's pieces add up to the kit price");
assert.strictEqual(L.filter(x => x.item === 0).reduce((n, x) => n + x.weight_g, 0), 3 * (600 + 390 + 400));

assert.strictEqual(t.describe(L), "Fitness kit: Pilates ring, Pilates ball (soft, inflatable), Yoga block - Pilates Complete Kit (Coffee) x3 Rs 38997 + "
    + L[9].name + " x2 Rs 2998", "whole order: kits and units merged into xN");
assert.ok(t.describe(L.filter(x => x.set === "0.2")).startsWith("Fitness kit:"), "one whole kit in a box is described as a kit");
const rings = L.filter(x => x.item === 0 && x.piece === 0);
assert.match(t.describe(rings), / x3 Rs \d+$/, "three rings bundled read as x3");

// Admin page: grouping rows by kit copy or by item, and moving a row moves all its lines.
const html = fs.readFileSync(path.join(__dirname, "../../admin/orders.html"), "utf8");
const src = html.slice(html.indexOf("let DL_LINES = []"), html.indexOf("async function dlApi"));
const el = () => ({ style: {}, innerHTML: "", textContent: "", querySelectorAll: () => [] });
const els = {}; const document = { getElementById: (id) => (els[id] = els[id] || el()) };
const ui = new Function("document", src + "; return { set: (l, b) => { DL_LINES = l; DL_BOXES = b; }, get: () => DL_BOXES, dlGroups, dlSetView, dlMoveLines, dlAddBox };")(document);
ui.set(L, [{ lines: L.map(x => x.idx) }]);
assert.strictEqual(ui.dlGroups().length, 3 + 2, "Kit / unit: 3 kit rows + 2 ring rows");
ui.dlAddBox(); ui.dlAddBox();
assert.deepStrictEqual(ui.get().map(b => b.lines.length), [9, 1, 1], "a new box takes a whole row");
ui.dlMoveLines(L.filter(x => x.set === "0.1").map(x => x.idx).join(","), "1");
ui.dlMoveLines(L.filter(x => x.set === "0.2").map(x => x.idx).join(","), "2");
assert.deepStrictEqual(ui.get().map(b => b.lines.length), [3, 4, 4], "each kit in its own box (the loose rings went into the new boxes)");
assert.ok(ui.get()[1].weight_g >= 1390, "box weight follows its contents");
ui.dlSetView("item");
assert.strictEqual(ui.dlGroups().length, 3 + 1, "Item: ring, ball, block rows + one row for the 2 loose rings");
assert.match(els["dl-items"].innerHTML, /Split/, "a piece spread over boxes shows as Split");
ui.dlMoveLines(rings.map(x => x.idx).join(","), "0");
assert.strictEqual(ui.get()[0].lines.filter(i => rings.some(r => r.idx === i)).length, 3, "all rings bundled into one box");
console.log("15 checks passed");
