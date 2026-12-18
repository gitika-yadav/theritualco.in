// netlify/functions/shared/briefing.js
// Pure logic for the morning briefing: what needs attention, what to pack,
// who owes money, what is running low, which carts to chase. No network here,
// so tests/admin/briefing.test.js can run it on fixed data.

const { sellable } = require("./stock-reserve");
const { KIT_MAP, resolveKitVariant } = require("./kit-map");

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

const TO_SHIP = ["paid", "processing", "cod_unpaid", "gifted"];
const NO_MONEY = ["rto", "returned", "pending", "failed", "cancelled"];
const NON_SALE = ["creator_gift", "event_stock", "event_gift", "replacement"];
const LOW_STOCK = 5;          // website-sellable units at or below this are "low"
const NOT_SHIPPED_HOURS = 48; // paid but still not shipped
const NO_PICKUP_HOURS = 36;   // booked but the courier hasn't scanned it
const SLOW_DAYS = 5;          // shipped this long ago and still not delivered
const SYNC_STALE_HOURS = 12;  // Delhivery tracking sync runs every 3 hours

const isSale = o => !NON_SALE.includes(o.payment_method);
const isCod = o => o.payment_method === "cod" && o.channel !== "wholesale" && o.status !== "delivered";
const hoursSince = (iso, now) => (now - new Date(iso).getTime()) / HOUR;
const daysSince = (iso, now) => Math.floor((now - new Date(iso).getTime()) / DAY);
const ageText = (iso, now) => {
    const h = hoursSince(iso, now);
    if (h < 24) return `${Math.max(1, Math.round(h))}h`;
    const d = Math.floor(h / 24);
    return `${d} day${d === 1 ? "" : "s"}`;
};
const istDate = (d) => new Date(d).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const name = o => o.guest_name || "Customer";
// Customer-facing colour names (the DB stores Coffee for Oat Latte).
const COLOUR_NAME = { coffee: "Oat Latte", cream: "Vanilla Cream", pink: "Strawberry Milk", black: "Onyx Black" };
const colourName = c => COLOUR_NAME[String(c || "").toLowerCase().replace(/\s+/g, "")] || c;
const shortStatus = s => String(s || "").split(" · ")[0];

// Money in vs still owed, same rules as the orders dashboard ("Still to come").
function amountOwed(o) {
    if (NO_MONEY.includes(o.status) || !isSale(o)) return 0;
    const amt = o.amount_paise || 0;
    let paid;
    if (o.payment_method === "cod" && o.status === "delivered") paid = amt;
    else if (o.amount_paid_paise != null) paid = Math.min(o.amount_paid_paise, amt);
    else if (o.status === "cod_unpaid" || (o.payment_method === "cod" && o.status !== "delivered")) paid = 0;
    else paid = amt;
    return Math.max(0, amt - paid);
}

function itemSummary(items) {
    items = items || [];
    if (!items.length) return "";
    const one = i => `${i.product_name || i.product_id || ""}${i.color ? " · " + i.color : ""}${(i.quantity ?? i.qty) > 1 ? " × " + (i.quantity ?? i.qty) : ""}`;
    return items.length === 1 ? one(items[0]) : `${one(items[0])} + ${items.length - 1} more`;
}

// ── Things that need a person to look at them ────────────────────────────────
// Each flag: { level: "high" | "medium", text, order? }
function computeFlags(orders, now) {
    const flags = [];
    const add = (level, text, o) => flags.push({ level, text, id: o && o.id });

    for (const o of orders) {
        const st = String(o.delivery_status || "");
        if (TO_SHIP.includes(o.status)) {
            if (hoursSince(o.created_at, now) >= NOT_SHIPPED_HOURS) {
                add(daysSince(o.created_at, now) >= 5 ? "high" : "medium",
                    `${name(o)}: ${o.channel === "wholesale" ? "B2B order" : "paid"} but not shipped, waiting ${ageText(o.created_at, now)}`, o);
            }
            continue;
        }
        if (o.status !== "shipped") continue;
        const shippedAt = o.shipped_at || o.updated_at || o.created_at;
        const isDelhivery = o.courier === "Delhivery" && o.tracking_number;

        if (/RTO|undeliver|lost|damage|cancel|return|misroute|hold/i.test(st)) {
            add("high", `${name(o)}: courier says "${shortStatus(st)}". Check AWB ${o.tracking_number}`, o);
        } else if (isDelhivery && hoursSince(shippedAt, now) >= NO_PICKUP_HOURS && (!st || /^(manifested|not picked)/i.test(st))) {
            add("high", `${name(o)}: marked shipped ${ageText(shippedAt, now)} ago but Delhivery hasn't picked it up${st ? ` (${shortStatus(st)})` : ""}`, o);
        } else if (!isDelhivery && hoursSince(shippedAt, now) >= SLOW_DAYS * 24) {
            add("medium", `${name(o)}: sent by ${o.courier || "hand"} ${ageText(shippedAt, now)} ago. Check it arrived and mark delivered`, o);
        } else if (isDelhivery && hoursSince(shippedAt, now) >= SLOW_DAYS * 24) {
            add("medium", `${name(o)}: in transit ${ageText(shippedAt, now)}${st ? `, last seen ${st.replace(/^[^·]*· /, "")}` : ""}`, o);
        }
    }

    // Is the Delhivery tracking sync still running?
    const tracked = orders.filter(o => o.status === "shipped" && o.courier === "Delhivery" && o.delivery_checked_at);
    if (tracked.length) {
        const latest = Math.max(...tracked.map(o => new Date(o.delivery_checked_at).getTime()));
        if ((now - latest) / HOUR >= SYNC_STALE_HOURS) {
            flags.push({ level: "high", text: `Delhivery tracking hasn't updated for ${ageText(new Date(latest).toISOString(), now)}. The sync job may have stopped` });
        }
    }

    const rank = { high: 0, medium: 1 };
    return flags.sort((a, b) => rank[a.level] - rank[b.level]);
}

// ── Orders still to pack, oldest first ───────────────────────────────────────
function toPack(orders, now) {
    return orders.filter(o => TO_SHIP.includes(o.status))
        .sort((a, b) => new Date(a.created_at) - new Date(b.created_at))
        .map(o => ({
            id: o.id, name: name(o), items: itemSummary(o.items), b2b: o.channel === "wholesale",
            waiting: ageText(o.created_at, now), late: hoursSince(o.created_at, now) >= NOT_SHIPPED_HOURS,
            amount: (o.amount_paise || 0) / 100, owed: isCod(o) ? 0 : amountOwed(o) / 100, cod: isCod(o), gift: !!o.is_gift,
        }));
}

// ── Money still owed ─────────────────────────────────────────────────────────
// Listed one by one, except retail cash-on-delivery orders not yet delivered:
// collecting on delivery is normal, so those are only summed.
function moneyOwed(orders, now) {
    const list = [], cod = { count: 0, amount: 0 };
    for (const o of orders) {
        const owed = amountOwed(o) / 100;
        if (!owed) continue;
        if (isCod(o)) { cod.count++; cod.amount += owed; continue; }
        const where = o.status === "delivered" ? `delivered${o.delivered_at ? " " + ageText(o.delivered_at, now) + " ago" : ""}`
            : o.status === "shipped" ? "on the way" : "not shipped yet";
        list.push({ id: o.id, name: name(o), owed, total: (o.amount_paise || 0) / 100, where, since: ageText(o.created_at, now), created_at: o.created_at });
    }
    list.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
    return { list, cod, people: new Set(list.map(r => r.name)).size, total: list.reduce((s, r) => s + r.owed, 0) + cod.amount };
}

// ── Low stock (website-sellable units, after the safety reserve) ─────────────
function lowStock(inventory) {
    const rows = (inventory || []).filter(r => r.active !== false);
    const key = c => String(c || "").toLowerCase().replace(/\s+/g, "");
    const stock = {};
    for (const r of rows) stock[`${r.product_id}|${key(r.color)}`] = sellable(r.stock, r.color);

    const kitIds = new Set(Object.keys(KIT_MAP));
    const items = rows
        .filter(r => !kitIds.has(r.product_id) && !/kit/i.test(r.product_id) && (Number(r.stock) || 0) + (Number(r.sold) || 0) > 0)
        .map(r => ({ name: r.product_name, color: colourName(r.color), left: sellable(r.stock, r.color), held: (Number(r.stock) || 0) - sellable(r.stock, r.color) }))
        .filter(r => r.left <= LOW_STOCK)
        .sort((a, b) => a.left - b.left || String(a.name).localeCompare(b.name));

    // Kits that can no longer be sold in a colour because a piece ran out.
    const colours = [...new Set(rows.filter(r => r.product_id === "pilates-ring").map(r => r.color))];
    const kitsOut = [];
    for (const kit of Object.values(KIT_MAP)) {
        if (kit.components.some(c => c.color)) continue; // fixed-colour sets
        const { components } = resolveKitVariant(kit, { weight: "1kg" });
        for (const colour of colours) {
            const short = components.filter(c => {
                const cc = (c.colorMap && c.colorMap[colour]) || colour;
                return (stock[`${c.product_id}|${key(cc)}`] || 0) < (c.qty || 1);
            });
            if (short.length) kitsOut.push({ kit: kit.name, color: colourName(colour), because: short.map(c => c.product_id) });
        }
    }
    return { items, kitsOut };
}

// ── Carts left at checkout ───────────────────────────────────────────────────
// Sessions from the last 3 days, at least 1 hour old, not converted, and with
// no later order from the same email or phone.
function cartsToChase(sessions, orders, now, site = "https://theritualco.in") {
    const digits = p => String(p || "").replace(/\D/g, "").slice(-10);
    return (sessions || [])
        .filter(s => !s.converted_at && hoursSince(s.created_at, now) >= 1 && hoursSince(s.created_at, now) <= 72)
        .filter(s => !orders.some(o => new Date(o.created_at) >= new Date(s.created_at) && !["pending", "failed"].includes(o.status) &&
            ((s.email && o.guest_email && o.guest_email.toLowerCase() === s.email.toLowerCase()) ||
             (digits(s.phone) && digits(o.guest_phone) === digits(s.phone)))))
        .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
        .map(s => ({ name: s.name || s.email || "Someone", total: Number(s.total) || 0, ago: ageText(s.created_at, now),
            reminded: !!s.reminded_at, phone: s.phone || "", link: s.token ? `${site}/cart.html?restore=${encodeURIComponent(s.token)}` : "" }));
}

// ── Yesterday in numbers (IST) ───────────────────────────────────────────────
function yesterday(orders, now) {
    const day = istDate(now - DAY);
    const sales = orders.filter(o => istDate(o.created_at) === day && isSale(o) && !NO_MONEY.includes(o.status));
    const web = sales.filter(o => o.channel !== "wholesale" && o.channel !== "amazon");
    const sum = list => list.reduce((s, o) => s + (o.amount_paise || 0), 0) / 100;
    return { date: day, orders: sales.length, revenue: sum(sales), web: web.length, webRevenue: sum(web), aov: web.length ? Math.round(sum(web) / web.length) : 0 };
}

function buildBriefing({ orders = [], inventory = [], sessions = [] }, now = Date.now()) {
    return {
        flags: computeFlags(orders, now),
        pack: toPack(orders, now),
        owed: moneyOwed(orders, now),
        stock: lowStock(inventory),
        carts: cartsToChase(sessions, orders, now),
        yesterday: yesterday(orders, now),
    };
}

module.exports = { buildBriefing, computeFlags, toPack, moneyOwed, lowStock, cartsToChase, yesterday, amountOwed };
