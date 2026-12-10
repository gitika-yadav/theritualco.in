// netlify/functions/shared/incoming-stock.js
// Stock that's been ordered but hasn't arrived, shown on /admin/inventory.
// Edit this list when a new purchase order is placed or when stock lands
// (remove the lines once the units are added to the inventory table).

const INCOMING = [
    // Quadra QF029261113040 (invoice 13 Nov 2026): 100 each in Pink, Cream, Oat Latte.
    ...["Pink", "Cream", "Coffee"].flatMap(colour => [
        { product_id: "yoga-mat-5mm", colour, qty: 100, eta: "2027-01-20", ref: "Quadra QF029261113040", eta_estimate: true },
        { product_id: "ankle-weights-2lb", colour, qty: 100, eta: "2027-01-20", ref: "Quadra QF029261113040", eta_estimate: true },
    ]),
];

module.exports = { INCOMING };
