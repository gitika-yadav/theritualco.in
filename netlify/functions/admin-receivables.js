// netlify/functions/admin-receivables.js
// /admin/receivables: who owes money, for how long, and follow-up notes. Owner only.
//   GET                                   → { owed, cod }
//   POST {action:"payment", id, amount}   → adds a payment (₹) to the order's amount paid
//   POST {action:"note", id, expected_on, note}
//   POST {action:"reminded", id}          → stamps last_reminded_at

const { createClient } = require("@supabase/supabase-js");
const { adminRole, getTokenFromEvent } = require("./shared/verify-admin-token");
const { loadOwed } = require("./shared/receivables");

const json = (statusCode, body) => ({ statusCode, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify(body) });

async function codPipeline(sb) {
    const { data, error } = await sb.from("orders")
        .select("created_at, guest_name, status, amount_paise, amount_paid_paise, delivered_at")
        .eq("payment_method", "cod").in("status", ["cod_unpaid", "shipped"]);
    if (error) throw error;
    const rows = data.map(o => ({ name: o.guest_name, status: o.status, amount: Math.round((Number(o.amount_paise) - Number(o.amount_paid_paise || 0)) / 100) }));
    return { orders: rows.length, amount: rows.reduce((a, r) => a + r.amount, 0), rows };
}

exports.handler = async (event) => {
    if (adminRole(getTokenFromEvent(event)) !== "owner") return json(401, { error: "Unauthorized" });
    const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

    try {
        if (event.httpMethod === "GET") {
            const [owed, cod] = await Promise.all([loadOwed(sb), codPipeline(sb)]);
            return json(200, { owed, cod });
        }
        if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });

        const b = JSON.parse(event.body || "{}");
        if (!b.id) return json(400, { error: "id required" });

        if (b.action === "payment") {
            const rupees = Number(b.amount);
            if (!(rupees > 0)) return json(400, { error: "Enter the amount received" });
            const { data: o, error } = await sb.from("orders").select("amount_paise, amount_paid_paise").eq("id", b.id).single();
            if (error) throw error;
            let paid = Math.min(Number(o.amount_paise), Number(o.amount_paid_paise || 0) + Math.round(rupees * 100));
            if (Number(o.amount_paise) - paid < 100) paid = Number(o.amount_paise); // paise left over = paid in full
            const { error: e2 } = await sb.from("orders").update({ amount_paid_paise: paid, updated_at: new Date().toISOString() }).eq("id", b.id);
            if (e2) throw e2;
            return json(200, { ok: true, paid: paid / 100, due: (Number(o.amount_paise) - paid) / 100 });
        }
        if (b.action === "note") {
            const row = { order_id: b.id, expected_on: b.expected_on || null, note: (b.note || "").trim().slice(0, 300) || null, updated_at: new Date().toISOString() };
            const { error } = await sb.from("receivable_notes").upsert(row, { onConflict: "order_id" });
            if (error) throw error;
            return json(200, { ok: true });
        }
        if (b.action === "reminded") {
            const now = new Date().toISOString();
            const { error } = await sb.from("receivable_notes").upsert({ order_id: b.id, last_reminded_at: now, updated_at: now }, { onConflict: "order_id" });
            if (error) throw error;
            return json(200, { ok: true, last_reminded_at: now });
        }
        return json(400, { error: "Unknown action" });
    } catch (err) {
        console.error("admin-receivables:", err);
        return json(500, { error: err.message });
    }
};
