// The orders page lists every piece inside a kit so staff can pack it.
// Run: node tests/admin/kit-pack.test.js
const fs = require("fs"), path = require("path"), assert = require("assert");
const html = fs.readFileSync(path.join(__dirname, "../../admin/orders.html"), "utf8");
const start = html.indexOf("const COLOUR_LABEL");
const end = html.indexOf("// Staff tokens look like");
const { kitPieces, itemsSummary } = new Function(html.slice(start, end) + "; return { kitPieces, itemsSummary };")();

const kit = { product_name: "Pilates Complete Kit", color: "Coffee", is_kit: true, quantity: 2, kit_components: [
  { product_id: "yoga-mat-5mm", product_name: "The Ritual Mat (from Pilates Complete Kit)", color: "Coffee", weight: "5mm", quantity: 1 },
  { product_id: "pilates-ring", product_name: "The Ritual Ring (from Pilates Complete Kit)", color: "Coffee", weight: "Standard", quantity: 1 },
  { product_id: "capsule-2kg", product_name: "Capsule Dumbbells (from Pilates Complete Kit)", color: "Coffee", weight: "2 KG", quantity: 1 },
]};
const p = kitPieces(kit);
assert.deepStrictEqual(p[0], { name: "The Ritual Mat", weight: "5mm", colour: "Oat Latte", qty: 2 });
assert.strictEqual(p[1].weight, "", "'Standard' weight is hidden");
assert.strictEqual(p[2].name, "Capsule Dumbbells");
assert.strictEqual(itemsSummary([kit]), "Pilates Complete Kit · Oat Latte × 2 (6 pieces)");
assert.strictEqual(itemsSummary([{ product_name: "The Ritual Ball", color: "Pink", quantity: 1 }]), "The Ritual Ball · Strawberry Milk");
console.log("4 checks passed");
