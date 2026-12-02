// One name and id per product for every GA4 ecommerce event, so view_item,
// add_to_cart, begin_checkout and purchase all report against the same row.
// The browser copy lives in javascript/cart.js (GA_ITEMS); tests/ga4/items.test.js
// fails if the two drift apart.

// product id as stored in carts / orders → [GA item_id, GA item_name, weight implied by the id]
const GA_ITEMS = {
    "capsule-dumbbell":    ["capsule-dumbbell", "Capsule Dumbbells"],
    "capsule-1kg":         ["capsule-dumbbell", "Capsule Dumbbells", "1 KG"],
    "capsule-2kg":         ["capsule-dumbbell", "Capsule Dumbbells", "2 KG"],
    "ankle-weights-2lb":   ["ankle-weights-2lb", "The Ritual Cuffs"],
    "yoga-mat-5mm":        ["yoga-mat-5mm", "The Ritual Mat"],
    "pilates-ball":        ["pilates-ball", "The Ritual Ball"],
    "pilates-ring":        ["pilates-ring", "The Ritual Ring"],
    "yoga-block":          ["yoga-block", "The Ritual Block"],
    "yoga-belt":           ["yoga-belt", "The Ritual Belt"],
    "grip-socks":          ["grip-socks", "The Ritual Grip Socks"],
    "grip-socks-trio":     ["grip-socks-trio", "The Ritual Socks — The Trio"],
    "pilates-starter-kit": ["pilates-starter-kit", "Pilates Starter Kit"],
    "pilates-sculpt-kit":  ["pilates-sculpt-kit", "Pilates Sculpt Kit"],
    "pilates-complete-kit":["pilates-complete-kit", "Pilates Complete Kit"],
    "yoga-essentials-kit": ["yoga-essentials-kit", "Yoga Essentials Kit"],
    "yoga-studio-kit":     ["yoga-studio-kit", "Yoga Studio Kit"],
};

const KITS = ["pilates-starter-kit", "pilates-sculpt-kit", "pilates-complete-kit", "yoga-essentials-kit", "yoga-studio-kit"];

const COLOUR = { black: "Onyx Black", cream: "Vanilla Cream", pink: "Strawberry Milk", coffee: "Oat Latte" };

function colourName(c) {
    const s = String(c || "").trim();
    return COLOUR[s.toLowerCase()] || s;
}

// line: { id, name, color, weight, price, qty }  →  GA4 item
function gaItem(line, qty) {
    const known = GA_ITEMS[line.id];
    const name = known ? known[1] : String(line.name || line.id || "").replace(/\s*\(Pre-order[^)]*\)/i, "");
    const variant = [colourName(line.color), line.weight || (known && known[2])].filter(Boolean).join(" / ");
    return {
        item_id: known ? known[0] : line.id,
        item_name: name,
        item_variant: variant || undefined,
        item_category: KITS.includes(line.id) ? "Kit" : undefined,
        price: Number(line.price) || 0,
        quantity: qty != null ? qty : (line.qty || 1),
    };
}

module.exports = { GA_ITEMS, KITS, COLOUR, gaItem };
