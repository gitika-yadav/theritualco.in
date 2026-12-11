// netlify/functions/shared/incoming-stock.js
// Stock that's been ordered but hasn't arrived, shown on /admin/inventory.
// Edit this list when a new purchase order is placed or when stock lands
// (remove the lines once the units are added to the inventory table).
// Colours use the inventory names: Black, Cream, Pink, Coffee (= Oat Latte / "milk tea" on the invoice).

const QUADRA = { eta: "2027-01-20", ref: "Quadra QF029261113040", eta_estimate: true };

const split = (product_id, qtyByColour) =>
    Object.entries(qtyByColour).map(([colour, qty]) => ({ product_id, colour, qty, ...QUADRA }));

const INCOMING = [
    // Quadra QF029261113040 (invoice 13 Nov 2026)
    ...["Pink", "Cream", "Coffee"].flatMap(colour => [
        { product_id: "yoga-mat-5mm", colour, qty: 100, ...QUADRA },
        { product_id: "ankle-weights-2lb", colour, qty: 100, ...QUADRA },
    ]),
    // Upcoming launches on the same order
    ...["weighted-ring-1", "weighted-ring-2", "weighted-ring-3", "barbell-curve-7.5kg"]
        .flatMap(id => split(id, { Pink: 5, Black: 5, Cream: 10, Coffee: 30 })),
    ...split("resistance-bands", { Pink: 20, Black: 20, Coffee: 60 }),
    ...split("resistance-loops", { Pink: 20, Black: 20, Cream: 20, Coffee: 40 }),

    // Quadra QF029261211035 (invoice 11 Dec 2026): reorder of rings and dumbbells. Leaves China
    // end of December, travels with the order above, so same ~20 Jan arrival.
    // Dumbbell colour isn't written on the invoice; the photos show Oat Latte (confirm with Kony).
    ...[
        { product_id: "pilates-ring", colour: "Coffee", qty: 140 },
        { product_id: "pilates-ring", colour: "Cream", qty: 70 },
        { product_id: "capsule-2kg", colour: "Coffee", qty: 120 },
        { product_id: "capsule-1kg", colour: "Coffee", qty: 90 },
    ].map(i => ({ ...i, eta: "2027-01-20", ref: "Quadra QF029261211035", eta_estimate: true })),
];

module.exports = { INCOMING };
