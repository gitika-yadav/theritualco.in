// netlify/functions/admin-check-payment.js
// "Check payment" button on /admin/orders for an online order stuck on "pending".
// Asks Razorpay whether the order was actually paid; if so, confirms it exactly
// like verify-payment / the webhook would (stock, emails, GA4, Meta).
//   POST { order_id }  → { result: "paid" | "unpaid" | "already_paid" | ... , payment_id? }
// Owner, staff or ops (anyone with the orders area).

const Razorpay = require("razorpay");
const { createClient } = require("@supabase/supabase-js");
const { hasArea, getTokenFromEvent } = require("./shared/verify-admin-token");
const { logActivity } = require("./shared/admin-users");
const { findCapturedPayment, settleOrder } = require("./shared/settle-payment");

const json = (statusCode, body) => ({ statusCode, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify(body) });

exports.handler = async (event) => {
    if (!hasArea(getTokenFromEvent(event), "orders")) return json(401, { error: "Unauthorized" });
    if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });

    let b;
    try { b = JSON.parse(event.body || "{}"); } catch { return json(400, { error: "Bad JSON" }); }
    if (!b.order_id) return json(400, { error: "order_id required" });

    const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
    try {
        const { data: order, error } = await supabase.from("orders").select("*").eq("id", b.order_id).single();
        if (error || !order) return json(404, { error: "Order not found" });
        if (order.status !== "pending") return json(200, { result: "already_" + order.status });
        if (!String(order.razorpay_order_id || "").startsWith("order_")) return json(200, { result: "not_online" });

        const razorpay = new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET });
        const payment = await findCapturedPayment(razorpay, order.razorpay_order_id);
        if (!payment) return json(200, { result: "unpaid" });

        const result = await settleOrder({ supabase, order, payment, event, source: "admin-check" });
        await logActivity(supabase, event, "payment_check", { order_id: b.order_id, result });
        return json(200, { result, payment_id: payment.id });
    } catch (e) {
        console.error("[ADMIN_CHECK_PAYMENT]", e.message);
        return json(500, { error: e.message });
    }
};
