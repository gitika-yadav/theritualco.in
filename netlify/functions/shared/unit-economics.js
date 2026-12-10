// Contribution margins for the Analytics page.
//
//   Net revenue  = what customers paid, less GST
//   CM1          = net revenue − landed product cost
//   CM2          = CM1 − packaging − shipping (estimate) − payment fees
//   CM3          = CM2 − Meta ad spend − gifts & replacements sent out
//   CM4          = CM3 − fixed costs for the period (staff, editor, CA, software, utilities)
//
// Costs come from the product_costs table. Shipping is an estimate from packed
// weight until Delhivery charges are pulled in per order.

const { PACKAGES, FALLBACK } = require("./shipping-config");

const FIXED_COSTS_PER_MONTH = 64500;       // ₹, Dec 2026: staff, intern, editor, CA, software, utilities
const SHIP_BASE = 60, SHIP_PER_KG = 45;    // ₹ per order + ₹ per kg packed (Delhivery surface, roughly)
const GATEWAY_RATE = 0.02;                 // Razorpay on online payments
const COD_FEE = 45;                        // ₹ courier COD charge per COD order (estimate)

const SALE = ["paid", "cod_unpaid", "shipped", "delivered"];
const RTO = ["rto", "returned"];
const GIVEAWAY = ["creator_gift", "replacement"]; // shipped free: product + box + courier count as marketing
const qtyOf = i => Number(i.quantity ?? i.qty ?? 1) || 1;

// How each kit is actually packed: number of rigid kit boxes, and which pieces
// still go in their own box. Kits not listed: one kit box, the mat in its own box.
const KIT_PACKING = {
    "pilates-complete-kit": { kitBoxes: 2, ownBox: ["yoga-mat-5mm"] },
    "pilates-sculpt-kit":   { kitBoxes: 1, ownBox: ["pilates-ring"] },
};
const DEFAULT_KIT_PACKING = { kitBoxes: 1, ownBox: ["yoga-mat-5mm"] };

// Every physical unit in an order line: kits expand into their pieces.
function units(line) {
    const n = qtyOf(line);
    if (line.is_kit && Array.isArray(line.kit_components) && line.kit_components.length) {
        return line.kit_components.map(k => ({ product_id: k.product_id, qty: (Number(k.quantity) || 1) * n }));
    }
    return [{ product_id: line.product_id, qty: n }];
}

function lineCosts(line, costs, missing) {
    let product = 0, packaging = 0, weight = 0;
    const n = qtyOf(line);
    const pack = KIT_PACKING[line.product_id] || DEFAULT_KIT_PACKING;
    for (const u of units(line)) {
        const c = costs[u.product_id];
        if (!c || c.landed == null) missing.add(u.product_id);
        else product += c.landed * u.qty;
        weight += ((PACKAGES[u.product_id] || FALLBACK).weight_g / 1000) * u.qty;
        // Single items ship in their own box; inside a kit only the pieces in pack.ownBox do.
        if (!line.is_kit || pack.ownBox.includes(u.product_id)) packaging += ((c && c.packaging) || 0) * u.qty;
    }
    if (line.is_kit) {
        const own = costs[line.product_id];                  // e.g. the Socks Trio paper box
        packaging += ((own && own.packaging) || ((costs._kit_box && costs._kit_box.packaging) || 0) * pack.kitBoxes) * n;
    }
    return { product, packaging, weight };
}

function gstRate(line, costs) {
    const c = costs[line.product_id];
    return c && c.gst != null ? c.gst : 0.18;
}

function orderEconomics(o, costs, missing) {
    const items = o.items || [];
    const gross = items.reduce((s, i) => s + (Number(i.unit_paise) || 0) * qtyOf(i), 0);
    const paid = Number(o.amount_paise) || 0;
    let net = 0, product = 0, packaging = 0, weight = 0;
    for (const i of items) {
        const share = gross ? ((Number(i.unit_paise) || 0) * qtyOf(i)) / gross : 1 / items.length;
        net += (paid * share) / (1 + gstRate(i, costs));
        const lc = lineCosts(i, costs, missing);
        product += lc.product; packaging += lc.packaging; weight += lc.weight;
    }
    const selfPickup = /self pickup/i.test(o.shipping_address || "") || o.channel === "event";
    // Real Delhivery charge when delhivery-sync has recorded it (it already includes the COD charge).
    const actual = o.shipping_cost_paise != null ? Number(o.shipping_cost_paise) / 100 : null;
    const shipping = actual != null ? actual : selfPickup ? 0 : Math.round(SHIP_BASE + SHIP_PER_KG * weight);
    const codFee = o.payment_method === "cod" && actual == null ? COD_FEE : 0;
    const fees = o.payment_method === "online" ? (paid / 100) * GATEWAY_RATE : codFee;
    // Studio orders go out in the factory's outer cartons (already in landed cost): no retail boxes.
    if (o.channel === "wholesale") packaging = 0;
    return { net: net / 100, product: product / 100, packaging: packaging / 100, shipping, fees, actualShipping: actual != null, selfPickup };
}

const blank = () => ({ orders: 0, net: 0, product: 0, packaging: 0, shipping: 0, fees: 0, shippedActual: 0, shippedEstimated: 0, rto: 0 });
function add(t, e) {
    t.orders++; for (const k of ["net", "product", "packaging", "shipping", "fees"]) t[k] += e[k];
    if (e.actualShipping) t.shippedActual++; else if (!e.selfPickup) t.shippedEstimated++;
}

function finish(t, adSpend, giveaways, fixed) {
    const r = x => Math.round(x);
    const cm1 = t.net - t.product, cm2 = cm1 - t.packaging - t.shipping - t.fees;
    const cm3 = cm2 - adSpend - giveaways, cm4 = cm3 - fixed;
    const pct = x => (t.net ? Math.round((x / t.net) * 1000) / 10 : null);
    return {
        orders: t.orders, net_revenue: r(t.net),
        shipping_actual: t.shippedActual, shipping_estimated: t.shippedEstimated, rto_orders: t.rto,
        product_cost: r(t.product), packaging: r(t.packaging), shipping: r(t.shipping), payment_fees: r(t.fees),
        ad_spend: r(adSpend), giveaways: r(giveaways), fixed_costs: r(fixed),
        cm1: r(cm1), cm2: r(cm2), cm3: r(cm3), cm4: r(cm4),
        cm1_pct: pct(cm1), cm2_pct: pct(cm2), cm3_pct: pct(cm3), cm4_pct: pct(cm4),
        per_order: t.orders ? { cm1: r(cm1 / t.orders), cm2: r(cm2 / t.orders), cm3: r(cm3 / t.orders) } : null,
    };
}

// orders: rows with items, amount_paise, status, payment_method, channel, shipping_address
// costRows: product_costs rows; adSpend: ₹ Meta spend in the period; days: length of the period
function contributionMargins(orders, costRows, adSpend, days) {
    const costs = {};
    (costRows || []).forEach(c => { costs[c.product_id] = { landed: c.landed_cost_paise, packaging: c.packaging_paise || 0, gst: c.gst_rate != null ? Number(c.gst_rate) : null }; });
    const missing = new Set();
    const d2c = blank(), studio = blank();
    let giveaways = 0;

    for (const o of orders || []) {
        if (GIVEAWAY.includes(o.payment_method)) {
            const e = orderEconomics({ ...o, amount_paise: 0 }, costs, missing);
            giveaways += e.product + e.packaging + e.shipping;
            continue;
        }
        // Returned to origin: no sale, but we paid the courier both ways (stock comes back).
        if (RTO.includes(o.status) && o.channel !== "event") {
            const e = orderEconomics(o, costs, new Set());
            const t = o.channel === "wholesale" ? studio : d2c;
            t.shipping += e.shipping; t.rto++;
            if (e.actualShipping) t.shippedActual++; else t.shippedEstimated++;
            continue;
        }
        if (!SALE.includes(o.status) || o.channel === "event") continue;
        if (["event_gift", "event_stock"].includes(o.payment_method)) continue;
        add(o.channel === "wholesale" ? studio : d2c, orderEconomics(o, costs, missing));
    }

    const fixed = (FIXED_COSTS_PER_MONTH * (Number(days) || 30)) / 30;
    const total = blank();
    for (const t of [d2c, studio]) { for (const k of Object.keys(total)) total[k] += t[k]; }

    return {
        d2c: finish(d2c, adSpend || 0, giveaways, 0),
        studios: finish(studio, 0, 0, 0),
        total: finish(total, adSpend || 0, giveaways, fixed),
        missing_costs: [...missing].filter(Boolean).sort(),
        assumptions: { fixed_per_month: FIXED_COSTS_PER_MONTH, ship_base: SHIP_BASE, ship_per_kg: SHIP_PER_KG, gateway_rate: GATEWAY_RATE, cod_fee: COD_FEE },
    };
}

module.exports = { contributionMargins, _units: units };
