// netlify/functions/event-inventory.js
// Backs admin/event-inventory.html. Actions:
//   GET  ?action=list                          -> { events: [...] }
//   POST { action:"add", ... }                 -> log stock going out
//   POST { action:"return", id, qty_returned, qty_damaged, qty_missing, date_returned, return_note }
//   POST { action:"return_batch", items:[{id, qty_returned, qty_damaged, qty_missing}], date_returned, return_note }
//        -> log returns for several products (e.g. a whole event) in one go
//   POST { action:"notify_out", event_name, date_out, notes, rows:[{product_id, product_name, color, qty_leased}] }
//        -> one email to the marketing team (CC owner) after a batch of "add"s
//   POST { action:"pool_move", product_id, product_name, color, qty, note }
//        -> add (+qty) or take out (-qty) opened stock from the event pool;
//           website stock moves the other way by the same amount
// "add" draws from the event pool and is refused if the pool doesn't have enough.
// All actions require the same admin session token used by orders.html/compliance.html.

const { createClient } = require("@supabase/supabase-js");
const { verifyAdminToken, getTokenFromEvent, hasArea, adminRole, adminUser } = require("./shared/verify-admin-token");
const { logActivity } = require("./shared/admin-users");
const { poolAvailable: poolAvailableFor } = require("./shared/event-pool");
const { stockOutEmail, stockBackEmail } = require("./shared/event-ops");
const { sendTeamEmail } = require("./shared/team-email");

// Team emails never block the stock change itself.
async function notifyTeam(build) {
    try { const m = build(); await sendTeamEmail(m.subject, m.html); }
    catch (e) { console.error("[EVENT_STOCK_EMAIL]", e.message); }
}

const supabase = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_KEY
);
const poolAvailable = (product_id, color) => poolAvailableFor(supabase, product_id, color);

exports.handler = async (event) => {
    const token = getTokenFromEvent(event);
    if (!hasArea(token, "inventory")) {
        return { statusCode: 401, body: JSON.stringify({ error: "Unauthorised" }) };
    }

    try {
        const action = event.queryStringParameters?.action
            || (event.body ? JSON.parse(event.body).action : null);

        if (event.httpMethod === "GET" && action === "list") return await listEvents();

        if (event.httpMethod === "POST") {
            const body = JSON.parse(event.body || "{}");
            if (body.action === "list") return await listEvents();
            const run = { add: addItem, return: markReturn, return_batch: markReturnBatch, pool_move: poolMove }[body.action];
            if (run) {
                const me = adminUser(token);
                const res = await run(body, me.userId ? me.name : adminRole(token));
                if (res.statusCode === 200) {
                    const units = body.action === "add" ? Number(body.qty_leased) : body.action === "pool_move" ? Number(body.qty)
                        : body.action === "return" ? Number(body.qty_returned) : (body.items || []).reduce((s, i) => s + (Number(i.qty_returned) || 0), 0);
                    await logActivity(supabase, event, "event_stock", { action: { add: "out", return: "back", return_batch: "back", pool_move: "pool" }[body.action], event: body.event_name || null, units: units || null });
                }
                return res;
            }
            if (body.action === "notify_out") {
                const rows = Array.isArray(body.rows) ? body.rows.filter(r => Number(r.qty_leased) > 0) : [];
                if (!body.event_name || !rows.length) return { statusCode: 400, body: JSON.stringify({ error: "event_name and rows required" }) };
                await notifyTeam(() => stockOutEmail(body.event_name, rows, body));
                return { statusCode: 200, body: JSON.stringify({ ok: true }) };
            }
        }

        return { statusCode: 400, body: JSON.stringify({ error: "Unknown or missing action" }) };
    } catch (err) {
        console.error("event-inventory function error:", err);
        return { statusCode: 500, body: JSON.stringify({ error: err.message }) };
    }
};

async function listEvents() {
    const [ev, pool] = await Promise.all([
        supabase.from("event_inventory").select("*").order("date_out", { ascending: false }),
        supabase.from("event_pool_moves").select("*").order("created_at", { ascending: false }),
    ]);
    if (ev.error) return { statusCode: 500, body: JSON.stringify({ error: ev.error.message }) };
    if (pool.error) return { statusCode: 500, body: JSON.stringify({ error: pool.error.message }) };
    return { statusCode: 200, body: JSON.stringify({ events: ev.data, pool_moves: pool.data }) };
}

// Moving opened stock into the event pool takes the same units off website
// stock (and taking it out of the pool puts them back), so the two never
// double count. Logged in the stock log with the pool note as the reason.
async function poolMove(body, actor) {
    const { product_id, product_name, color, note } = body;
    const qty = parseInt(body.qty, 10);
    if (!product_id || !color || !qty) {
        return { statusCode: 400, body: JSON.stringify({ error: "product, colour and a non-zero quantity are required" }) };
    }
    if (qty < 0) {
        const available = await poolAvailable(product_id, color);
        if (available + qty < 0) {
            return { statusCode: 400, body: JSON.stringify({ error: `Only ${Math.max(available, 0)} ${product_name || product_id} · ${color} in the pool right now` }) };
        }
    }
    const { data: inv, error: invErr } = await supabase
        .from("inventory").select("sku, stock").eq("product_id", product_id).ilike("color", color).maybeSingle();
    if (invErr) return { statusCode: 500, body: JSON.stringify({ error: invErr.message }) };
    if (!inv) return { statusCode: 400, body: JSON.stringify({ error: `No stock row for ${product_name || product_id} · ${color}` }) };
    if (qty > 0 && (inv.stock || 0) < qty) {
        return { statusCode: 400, body: JSON.stringify({ error: `Only ${inv.stock || 0} ${product_name || product_id} · ${color} in stock to move into the pool` }) };
    }

    const label = (note || "").trim();
    const reason = `${qty > 0 ? "Moved to" : "Taken back from"} event pool${label ? ": " + label : ""}`;
    const adjust = (delta, why) => supabase.rpc("adjust_stock", { p_sku: inv.sku, p_mode: "add", p_qty: delta, p_reason: why, p_actor: actor || "admin", p_field: "stock" });
    const adj = await adjust(-qty, reason);
    if (adj.error) return { statusCode: 500, body: JSON.stringify({ error: adj.error.message }) };

    const { data, error } = await supabase
        .from("event_pool_moves")
        .insert({ product_id, product_name: product_name || product_id, color, qty, note: label || null })
        .select()
        .single();
    if (error) {
        await adjust(qty, "Undo: event pool move failed");
        return { statusCode: 500, body: JSON.stringify({ error: error.message }) };
    }
    return { statusCode: 200, body: JSON.stringify({ move: data, stock: adj.data }) };
}

async function addItem(body) {
    const { event_name, product_id, product_name, color, qty_leased, date_out, notes } = body;
    if (!event_name || !product_id || !color || !qty_leased) {
        return { statusCode: 400, body: JSON.stringify({ error: "Missing required fields" }) };
    }
    const available = await poolAvailable(product_id, color);
    if (parseInt(qty_leased, 10) > available) {
        return { statusCode: 400, body: JSON.stringify({ error: `${product_name || product_id} · ${color}: only ${Math.max(available, 0)} in the event pool — add more to the pool first` }) };
    }

    const { data, error } = await supabase
        .from("event_inventory")
        .insert({
            event_name,
            product_id,
            product_name: product_name || product_id,
            color,
            qty_leased: parseInt(qty_leased, 10),
            qty_returned: 0,
            date_out: date_out || new Date().toISOString().slice(0, 10),
            status: "out",
            notes: notes || null,
        })
        .select()
        .single();

    if (error) return { statusCode: 500, body: JSON.stringify({ error: error.message }) };
    return { statusCode: 200, body: JSON.stringify({ item: data }) };
}

async function markReturn(body) {
    if (!body.id || body.qty_returned === undefined) {
        return { statusCode: 400, body: JSON.stringify({ error: "id and qty_returned required" }) };
    }
    const r = await applyReturn(body, body.date_returned, body.return_note);
    if (r.error) return { statusCode: r.status || 500, body: JSON.stringify({ error: r.error }) };
    await notifyTeam(() => stockBackEmail([r.item], body));
    return { statusCode: 200, body: JSON.stringify({ item: r.item }) };
}

async function markReturnBatch(body) {
    const items = Array.isArray(body.items) ? body.items : [];
    if (!items.length) return { statusCode: 400, body: JSON.stringify({ error: "items required" }) };
    const saved = [];
    for (const it of items) {
        const r = await applyReturn(it, body.date_returned, body.return_note);
        if (r.error) {
            return { statusCode: r.status || 500, body: JSON.stringify({ error: r.error, saved: saved.map(x => x.id) }) };
        }
        saved.push(r.item);
    }
    await notifyTeam(() => stockBackEmail(saved, body));
    return { statusCode: 200, body: JSON.stringify({ items: saved }) };
}

// Quantities are totals for the row (not increments): good back, damaged, missing.
async function applyReturn(it, date_returned, return_note) {
    const { data: current, error: fetchErr } = await supabase
        .from("event_inventory")
        .select("id, qty_leased, product_name, color")
        .eq("id", it.id)
        .single();
    if (fetchErr || !current) return { status: 404, error: "Record not found" };

    const n = (v) => Math.max(0, parseInt(v, 10) || 0);
    const qty_returned = n(it.qty_returned);
    const qty_damaged = n(it.qty_damaged);
    const qty_missing = n(it.qty_missing);
    const accounted = qty_returned + qty_damaged + qty_missing;
    if (accounted > current.qty_leased) {
        return { status: 400, error: `${current.product_name} · ${current.color}: ${accounted} counted but only ${current.qty_leased} went out` };
    }
    const status = accounted >= current.qty_leased ? "returned" : accounted > 0 ? "partial" : "out";

    const update = {
        qty_returned, qty_damaged, qty_missing, status,
        date_returned: date_returned || new Date().toISOString().slice(0, 10),
    };
    if (return_note !== undefined) update.return_note = (return_note || "").trim() || null;

    const { data, error } = await supabase
        .from("event_inventory")
        .update(update)
        .eq("id", it.id)
        .select()
        .single();
    if (error) return { error: error.message };
    return { item: data };
}
