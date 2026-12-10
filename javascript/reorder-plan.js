// javascript/reorder-plan.js
// Reorder maths for /admin/reorder (also loaded by tests/reorder). No DOM, no network.
//
// For one SKU at a selling speed of `rate` units a day:
//   supply      = on the shelf + already on order
//   runs out    = supply ÷ rate days from today (if the shipment lands in time)
//   order by    = runs out − lead time − safety days
//   quantity    = enough to cover `coverDays` (+ the safety buffer) once it lands,
//                 less whatever is still on the shelf when it lands; rounded up.
(function (root) {
    const LANDED_TO_EXW = 1.397; // landed cost ÷ this ≈ supplier price (freight, duty, port charges)

    function addDays(ymd, n) {
        const d = new Date(ymd + "T12:00:00+05:30");
        d.setDate(d.getDate() + Math.round(n));
        return d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    }
    const daysBetween = (a, b) => Math.round((new Date(b + "T12:00:00+05:30") - new Date(a + "T12:00:00+05:30")) / 864e5);

    function planSku(s, p, today) {
        // India-made products (socks, belts) have their own, much shorter lead time and no import costs.
        const local = (p.localProducts || []).includes(s.product_id);
        const lead = local && p.localLeadDays != null ? p.localLeadDays : p.leadDays;
        const rate = (p.basis === "retail" ? s.per_day_retail : s.per_day) * (1 + (p.growthPct || 0) / 100);
        const incoming = s.incoming_qty || 0;
        const eta = incoming && s.incoming && s.incoming.length ? s.incoming.map(i => i.eta).sort()[0] : null;
        const base = { local, lead_days: lead, sku: s.sku, product_id: s.product_id, colour: s.colour, colour_name: s.colour_name, hex: s.hex,
            stock: s.stock, incoming, eta, rate: Math.round(rate * 100) / 100, unit_cost: s.unit_cost, unit_price: s.unit_price };
        if (!(rate > 0)) {
            return { ...base, urgency: s.status === "launching" ? "launching" : "idle", qty: 0 };
        }
        const shelfDays = s.stock / rate;
        const etaDays = eta ? Math.max(0, daysBetween(today, eta)) : null;
        // A gap: today's shelf runs out before the shipment lands.
        const gap = etaDays != null && shelfDays < etaDays ? Math.round(etaDays - shelfDays) : 0;
        const runsOutIn = etaDays != null && shelfDays < etaDays ? etaDays + incoming / rate : (s.stock + incoming) / rate;
        const orderByIn = runsOutIn - lead - p.safetyDays;
        const orderDay = Math.max(0, orderByIn);
        // Units sold by day t (nothing sells while the shelf is empty waiting for a shipment).
        const soldBy = t => gap ? (t <= shelfDays ? rate * t : t <= etaDays ? s.stock : Math.min(s.stock + incoming, s.stock + rate * (t - etaDays)))
                               : Math.min(s.stock + incoming, rate * t);
        const leftAtArrival = Math.max(0, s.stock + incoming - soldBy(orderDay + lead));
        let qty = Math.max(0, rate * (p.coverDays + p.safetyDays) - leftAtArrival);
        const round = p.roundTo || 1;
        qty = Math.ceil(qty / round) * round;
        if (qty > 0 && p.minQty) qty = Math.max(qty, p.minQty);
        const urgency = orderByIn <= 0 ? "now" : orderByIn <= 30 ? "soon" : orderByIn <= 90 ? "later" : "fine";
        return {
            ...base, gap, gap_from: gap ? addDays(today, shelfDays) : null,
            runs_out_in: Math.round(runsOutIn), runs_out_on: addDays(today, runsOutIn),
            order_by_in: Math.round(orderByIn), order_by: addDays(today, orderByIn),
            arrives_on: addDays(today, orderDay + lead), qty, urgency,
            landed: s.unit_cost != null ? Math.round(qty * s.unit_cost) : null,
            supplier: s.unit_cost != null ? Math.round((qty * s.unit_cost) / (local ? 1 : LANDED_TO_EXW)) : null,
            retail: s.unit_price != null ? Math.round(qty * s.unit_price) : null,
        };
    }

    // products: admin-inventory "products" (each with skus). Returns plans + totals per urgency.
    function plan(products, p, today) {
        const rows = [];
        (products || []).forEach(pr => (pr.skus || []).forEach(s => rows.push({ ...planSku(s, p, today), product: pr.name })));
        const totals = {};
        rows.forEach(r => {
            const t = totals[r.urgency] = totals[r.urgency] || { skus: 0, qty: 0, landed: 0, supplier: 0, retail: 0 };
            t.skus++; t.qty += r.qty || 0; t.landed += r.landed || 0; t.supplier += r.supplier || 0; t.retail += r.retail || 0;
        });
        const order = { now: 0, soon: 1, later: 2, fine: 3, launching: 4, idle: 5 };
        rows.sort((a, b) => order[a.urgency] - order[b.urgency] || (a.order_by_in ?? 1e9) - (b.order_by_in ?? 1e9));
        return { rows, totals };
    }

    const api = { planSku, plan, addDays, LANDED_TO_EXW };
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else root.ReorderPlan = api;
})(typeof window !== "undefined" ? window : this);
