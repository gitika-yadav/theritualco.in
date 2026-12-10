// netlify/functions/shared/inventory-insights.js
// Turns the inventory table + order history into a per-SKU picture for
// /admin/inventory: what's on the shelf, what's leaving (by day and by
// channel), how many days it will last, and what's arriving.
//
// "Units out" counts every unit that physically left: sales, studio orders,
// gifts, replacements and event stock. Kits are broken into their pieces.
// Returned (RTO) and cancelled orders are not counted; their stock comes back.

const { KIT_MAP } = require("./kit-map");

const COLOURS = ["Black", "Cream", "Pink", "Coffee"];
const COLOUR_NAME = { Black: "Onyx Black", Cream: "Vanilla Cream", Pink: "Strawberry Milk", Coffee: "Oat Latte" };
const COLOUR_HEX = { Black: "#1f1f1f", Cream: "#efe6d6", Pink: "#f4bfd0", Coffee: "#a08571" };

// Display order and names for the products that are stocked by colour.
const PRODUCTS = [
    { id: "yoga-mat-5mm", name: "The Ritual Mat" },
    { id: "ankle-weights-2lb", name: "The Ritual Cuffs" },
    { id: "capsule-1kg", name: "Capsule Dumbbells 1 kg" },
    { id: "capsule-2kg", name: "Capsule Dumbbells 2 kg" },
    { id: "pilates-ring", name: "The Ritual Ring" },
    { id: "pilates-ball", name: "The Ritual Ball" },
    { id: "yoga-block", name: "The Ritual Block" },
    { id: "yoga-belt", name: "The Ritual Belt" },
    { id: "grip-socks", name: "The Ritual Socks" },
    // Upcoming launches (stock 0 until the Quadra order lands)
    { id: "weighted-ring-1", name: "Weighted Ring 5 lb" },
    { id: "weighted-ring-2", name: "Weighted Ring 8 lb" },
    { id: "weighted-ring-3", name: "Weighted Ring 10 lb" },
    { id: "barbell-curve-7.5kg", name: "The Ritual Bar" },
    { id: "resistance-bands", name: "The Ritual Bands" },
    { id: "resistance-loops", name: "The Ritual Loops" },
];

const OUT_STATUSES = ["paid", "cod_unpaid", "shipped", "delivered", "gifted"];
const LOW_DAYS = 21, CRITICAL_DAYS = 7, OVERSTOCK_DAYS = 180;

function normColour(c) {
    const s = String(c || "").trim().toLowerCase();
    if (!s) return null;
    if (s.startsWith("black") || s.includes("onyx")) return "Black";
    if (s.startsWith("cream") || s.includes("vanilla")) return "Cream";
    if (s.startsWith("pink") || s.includes("strawberry")) return "Pink";
    if (s.startsWith("coffee") || s.includes("oat") || s.includes("latte")) return "Coffee";
    return null;
}

function channelOf(o) {
    const pm = o.payment_method;
    if (pm === "creator_gift") return "gift";
    if (pm === "replacement") return "replacement";
    if (o.channel === "event" || pm === "event_gift" || pm === "event_stock") return "event";
    if (o.channel === "wholesale") return "studio";
    if (o.channel === "amazon") return "amazon";
    return "website";
}

function productIdOf(line) {
    const id = line.product_id;
    if (id === "capsule-dumbbell") return /2/.test(String(line.weight || "")) ? "capsule-2kg" : "capsule-1kg";
    return id;
}

const qtyOf = l => Number(l.quantity ?? l.qty ?? 1) || 1;

// Every physical unit in one order line: [{product_id, colour, qty}]
function unitsOf(line) {
    // Sold or lent out of the event pool: those pieces were never on the shelf.
    if (line.from_event_pool) return [];
    const n = qtyOf(line);
    const lineColour = normColour(line.color);
    if (Array.isArray(line.kit_components) && line.kit_components.length) {
        return line.kit_components.map(k => ({
            product_id: productIdOf(k),
            colour: normColour(k.color) || lineColour,
            qty: (Number(k.quantity ?? k.qty) || 1) * n,
        }));
    }
    if (line.product_id === "grip-socks-trio") {
        return ["Cream", "Pink", "Coffee"].map(c => ({ product_id: "grip-socks", colour: c, qty: n }));
    }
    const kit = KIT_MAP[line.product_id];
    if (kit) {
        return kit.components.map(c => {
            let pid = c.product_id;
            if (pid === "capsule-1kg" && /2/.test(String(line.weight || ""))) pid = "capsule-2kg";
            const col = c.color || (c.colorMap && lineColour && c.colorMap[lineColour]) || lineColour;
            return { product_id: pid, colour: normColour(col), qty: (c.qty || 1) * n };
        });
    }
    return [{ product_id: productIdOf(line), colour: lineColour, qty: n }];
}

function istDay(iso) { return new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }); }
function addDays(ymd, k) { const d = new Date(ymd + "T12:00:00+05:30"); d.setDate(d.getDate() + k); return istDay(d.toISOString()); }

/**
 * @param inventory rows {product_id, color, sku, stock, damaged, active}
 * @param orders rows {created_at, status, channel, payment_method, items}
 * @param costs rows {product_id, landed_cost_paise}
 * @param opts {today: "YYYY-MM-DD", days: 90, velocityDays: 30, incoming: [{product_id, colour, qty, eta, ref}]}
 */
function inventoryInsights(inventory, orders, costs, opts = {}) {
    const days = opts.days || 90, vDays = opts.velocityDays || 30;
    const today = opts.today || istDay(new Date().toISOString());
    const start = addDays(today, -(days - 1));
    const dates = Array.from({ length: days }, (_, i) => addDays(start, i));
    const idx = Object.fromEntries(dates.map((d, i) => [d, i]));
    const cost = Object.fromEntries((costs || []).map(c => [c.product_id, c.landed_cost_paise != null ? c.landed_cost_paise / 100 : null]));

    const key = (p, c) => `${p}|${c}`;
    const skus = {};
    (inventory || []).forEach(r => {
        const colour = normColour(r.color);
        if (!colour || !PRODUCTS.some(p => p.id === r.product_id)) return;
        skus[key(r.product_id, colour)] = {
            sku: r.sku, product_id: r.product_id, colour, colour_name: COLOUR_NAME[colour], hex: COLOUR_HEX[colour],
            stock: Math.max(0, r.stock || 0), damaged: r.damaged || 0, active: r.active !== false,
            unit_cost: cost[r.product_id] ?? null,
            unit_price: r.price_paise != null ? r.price_paise / 100 : null,
            daily: new Array(days).fill(0), by_channel: {}, out_7: 0, out_30: 0, out_30_retail: 0, out_90: 0, last_out: null,
            incoming: [],
        };
    });

    const unknown = {}; // units we couldn't place on a SKU (no colour etc.)
    const dailyByChannel = {};
    (orders || []).forEach(o => {
        if (!OUT_STATUSES.includes(o.status)) return;
        const day = istDay(o.created_at);
        const ch = channelOf(o);
        (o.items || []).forEach(line => unitsOf(line).forEach(u => {
            const s = skus[key(u.product_id, u.colour)];
            if (!s) {
                if (PRODUCTS.some(p => p.id === u.product_id)) unknown[u.product_id] = (unknown[u.product_id] || 0) + u.qty;
                return;
            }
            if (!s.last_out || day > s.last_out) s.last_out = day;
            if (day < start || day > today) return;
            s.daily[idx[day]] += u.qty;
            (dailyByChannel[ch] = dailyByChannel[ch] || new Array(days).fill(0))[idx[day]] += u.qty;
            s.out_90 += u.qty;
            s.by_channel[ch] = (s.by_channel[ch] || 0) + u.qty;
            if (day > addDays(today, -vDays)) {
                s.out_30 += u.qty;
                if (ch === "website" || ch === "amazon") s.out_30_retail += u.qty;
            }
            if (day > addDays(today, -7)) s.out_7 += u.qty;
        }));
    });

    (opts.incoming || []).forEach(inc => {
        const s = skus[key(inc.product_id, normColour(inc.colour))];
        if (s) s.incoming.push({ qty: inc.qty, eta: inc.eta, ref: inc.ref });
    });

    // A colour that has never been stocked or sold (e.g. there is no pink belt) isn't a SKU we carry.
    Object.keys(skus).forEach(k => { if (skus[k].stock === 0 && !skus[k].last_out && !skus[k].incoming.length) delete skus[k]; });

    const list = Object.values(skus).map(s => {
        const perDay = s.out_30 / vDays;
        const perDayRetail = s.out_30_retail / vDays;
        const cover = perDay > 0 ? Math.round(s.stock / perDay) : null; // null = nothing moving
        let status = "healthy";
        if (s.stock === 0 && !s.last_out && s.incoming.length) status = "launching"; // never stocked, first units on order
        else if (s.stock === 0) status = "sold_out";
        else if (cover !== null && cover <= CRITICAL_DAYS) status = "critical";
        else if (cover !== null && cover <= LOW_DAYS) status = "low";
        else if (cover === null || cover > OVERSTOCK_DAYS) status = "slow";
        const incomingQty = s.incoming.reduce((a, b) => a + b.qty, 0);
        return {
            ...s, per_day: Math.round(perDay * 100) / 100, days_cover: cover, status,
            per_day_retail: Math.round(perDayRetail * 100) / 100,
            days_cover_retail: perDayRetail > 0 ? Math.round(s.stock / perDayRetail) : null,
            runs_out_on: cover !== null && s.stock > 0 ? addDays(today, cover) : null,
            incoming_qty: incomingQty,
            incoming_value: s.unit_cost != null ? Math.round(s.unit_cost * incomingQty) : null,
            incoming_retail_value: s.unit_price != null ? Math.round(s.unit_price * incomingQty) : null,
            stock_value: s.unit_cost != null ? Math.round(s.unit_cost * s.stock) : null,
            retail_value: s.unit_price != null ? Math.round(s.unit_price * s.stock) : null,
        };
    });

    const products = PRODUCTS.map(p => {
        const rows = COLOURS.map(c => list.find(s => s.product_id === p.id && s.colour === c)).filter(Boolean);
        const sum = f => rows.reduce((a, r) => a + (r[f] || 0), 0);
        return { id: p.id, name: p.name, skus: rows, stock: sum("stock"), out_30: sum("out_30"), out_90: sum("out_90"), incoming: sum("incoming_qty"), value: sum("stock_value"), retail_value: sum("retail_value") };
    }).filter(p => p.skus.length);

    const totalDaily = new Array(days).fill(0);
    list.forEach(s => s.daily.forEach((v, i) => { totalDaily[i] += v; }));
    const channels = {};
    list.forEach(s => Object.entries(s.by_channel).forEach(([k, v]) => { channels[k] = (channels[k] || 0) + v; }));
    const colourTotals = COLOURS.map(c => ({
        colour: c, name: COLOUR_NAME[c], hex: COLOUR_HEX[c],
        stock: list.filter(s => s.colour === c).reduce((a, s) => a + s.stock, 0),
        out_30: list.filter(s => s.colour === c).reduce((a, s) => a + s.out_30, 0),
        out_90: list.filter(s => s.colour === c).reduce((a, s) => a + s.out_90, 0),
    }));

    return {
        today, dates, velocity_days: vDays,
        thresholds: { critical: CRITICAL_DAYS, low: LOW_DAYS, slow: OVERSTOCK_DAYS },
        totals: {
            units: list.reduce((a, s) => a + s.stock, 0),
            value: list.reduce((a, s) => a + (s.stock_value || 0), 0),
            retail_value: list.reduce((a, s) => a + (s.retail_value || 0), 0),
            damaged: list.reduce((a, s) => a + s.damaged, 0),
            out_7: list.reduce((a, s) => a + s.out_7, 0),
            out_30: list.reduce((a, s) => a + s.out_30, 0),
            out_90: list.reduce((a, s) => a + s.out_90, 0),
            incoming: list.reduce((a, s) => a + s.incoming_qty, 0),
            incoming_value: list.reduce((a, s) => a + (s.incoming_value || 0), 0),
            incoming_retail_value: list.reduce((a, s) => a + (s.incoming_retail_value || 0), 0),
            sold_out: list.filter(s => s.status === "sold_out").length,
            critical: list.filter(s => s.status === "critical").length,
            low: list.filter(s => s.status === "low").length,
            skus: list.length,
        },
        daily: totalDaily, daily_by_channel: dailyByChannel, channels, colours: colourTotals, products, unplaced: unknown,
    };
}

module.exports = { inventoryInsights, unitsOf, normColour, COLOURS, COLOUR_NAME, COLOUR_HEX };
