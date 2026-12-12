// netlify/functions/admin-stock-log.js
// /admin/stock-log: every stock change, and the story of each SKU.
//   GET ?days=60                      → { log, pool, skus }
//   POST {action:"adjust", sku, mode:"add"|"set", qty, reason, field:"stock"|"damaged"}
//   POST {action:"explain", id, reason}   → adds a reason to an unexplained change
// Anyone with the inventory area (owner, staff, ops). The actor is the person's name for team logins, else the role.

const { createClient } = require("@supabase/supabase-js");
const { adminRole, adminUser, hasArea, getTokenFromEvent } = require("./shared/verify-admin-token");
const { logActivity } = require("./shared/admin-users");
const { unitsOf, normColour } = require("./shared/inventory-insights");

const json = (statusCode, body) => ({ statusCode, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify(body) });
const OUT = ["paid", "cod_unpaid", "shipped", "delivered", "gifted"];

// Attach the order behind each checkout / cancellation row (same SKU, within 5 minutes).
function matchOrders(log, orders) {
    const near = (a, b) => Math.abs(new Date(a) - new Date(b)) < 5 * 60 * 1000;
    return log.map(r => {
        if (r.source !== "order" && r.source !== "order_back") return r;
        const colour = normColour(r.color);
        const hit = orders.find(o => {
            const when = r.source === "order" ? o.created_at : (o.restocked_at || o.cancelled_at || o.updated_at);
            return when && near(when, r.at) && (o.items || []).some(l => unitsOf(l).some(u => u.product_id === r.product_id && u.colour === colour) || l.product_id === r.product_id);
        });
        return hit ? { ...r, order: { name: hit.guest_name, status: hit.status, channel: hit.channel } } : r;
    });
}

// Per SKU since the start: units out in orders, held in the event pool, damaged, on the shelf.
function skuStories(inventory, orders, moves, events) {
    const k = (p, c) => `${p}|${normColour(c) || c}`;
    const out = {}, pool = {};
    orders.filter(o => OUT.includes(o.status)).forEach(o => (o.items || []).forEach(l => unitsOf(l).forEach(u => {
        if (!u.colour) return;
        const key = k(u.product_id, u.colour);
        out[key] = out[key] || { units: 0, orders: [] };
        out[key].units += u.qty;
        out[key].orders.push({ date: o.created_at, name: o.guest_name, qty: u.qty, channel: o.channel, payment_method: o.payment_method });
    })));
    moves.forEach(m => { const key = k(m.product_id, m.color); pool[key] = (pool[key] || 0) + m.qty; });
    const lost = {};
    events.forEach(e => {
        const key = k(e.product_id, e.color);
        const gone = e.qty_leased - e.qty_returned;
        pool[key] = (pool[key] || 0) - gone;
        lost[key] = (lost[key] || 0) + (e.status === "out" ? 0 : gone);
    });
    return inventory.map(r => {
        const key = k(r.product_id, r.color);
        const o = out[key] || { units: 0, orders: [] };
        return {
            sku: r.sku, product_id: r.product_id, product_name: r.product_name, color: r.color, colour: normColour(r.color),
            active: r.active, stock: r.stock || 0, damaged: r.damaged || 0,
            out_units: o.units, out_orders: o.orders.sort((a, b) => new Date(b.date) - new Date(a.date)).slice(0, 40),
            event_pool: Math.max(0, pool[key] || 0), event_lost: lost[key] || 0,
            accounted: (r.stock || 0) + o.units + Math.max(0, pool[key] || 0) + (lost[key] || 0),
        };
    });
}

exports.handler = async (event) => {
    const role = adminRole(getTokenFromEvent(event));
    if (!role || !hasArea(getTokenFromEvent(event), "inventory")) return json(401, { error: "Unauthorized" });
    // Team logins are recorded by name ("Kashish"), owner/staff by role.
    const me = adminUser(getTokenFromEvent(event));
    const actor = me.userId ? me.name : role;
    const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

    try {
        if (event.httpMethod === "POST") {
            const b = JSON.parse(event.body || "{}");
            const reason = String(b.reason || "").trim().slice(0, 200);
            if (!reason) return json(400, { error: "Write down why" });
            if (b.action === "adjust") {
                const qty = parseInt(b.qty, 10);
                if (!b.sku || !Number.isFinite(qty) || (b.mode === "add" && qty === 0) || (b.mode === "set" && qty < 0)) return json(400, { error: "Pick a SKU and a quantity" });
                const { data, error } = await sb.rpc("adjust_stock", { p_sku: b.sku, p_mode: b.mode === "set" ? "set" : "add", p_qty: qty, p_reason: reason, p_actor: actor, p_field: b.field === "damaged" ? "damaged" : "stock" });
                if (error) throw error;
                await logActivity(sb, event, "stock_adjust", { sku: b.sku, mode: b.mode === "set" ? "set" : "add", qty, reason });
                return json(200, { ok: true, value: data });
            }
            if (b.action === "explain") {
                const { error } = await sb.from("stock_log").update({ reason, actor }).eq("id", b.id).is("reason", null);
                if (error) throw error;
                return json(200, { ok: true });
            }
            return json(400, { error: "Unknown action" });
        }

        const days = Math.min(365, Math.max(7, parseInt((event.queryStringParameters || {}).days, 10) || 60));
        const since = new Date(Date.now() - days * 864e5).toISOString();
        const [log, inv, ord, moves, events] = await Promise.all([
            sb.from("stock_log").select("*").gte("at", since).order("at", { ascending: false }).limit(1000),
            sb.from("inventory").select("sku, product_id, product_name, color, stock, damaged, active").order("product_id"),
            sb.from("orders").select("created_at, updated_at, cancelled_at, restocked_at, guest_name, status, channel, payment_method, items"),
            sb.from("event_pool_moves").select("created_at, product_id, product_name, color, qty, note").order("created_at", { ascending: false }),
            sb.from("event_inventory").select("event_name, product_id, color, qty_leased, qty_returned, qty_missing, qty_damaged, status, date_out, date_returned, return_note"),
        ]);
        for (const r of [log, inv, ord, moves, events]) if (r.error) throw r.error;

        return json(200, {
            role, days,
            log: matchOrders(log.data, ord.data),
            pool_moves: moves.data.filter(m => new Date(m.created_at) >= new Date(since)),
            event_items: events.data,
            skus: skuStories(inv.data.filter(r => !/^(pilates|yoga)-kit|kit-\d/.test(r.product_id)), ord.data, moves.data, events.data),
            logging_since: "2026-12-11",
        });
    } catch (err) {
        console.error("admin-stock-log:", err);
        return json(500, { error: err.message });
    }
};
