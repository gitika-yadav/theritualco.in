// Safety net for the webhook: finds online orders still "pending" and asks
// Razorpay whether they were actually paid. Paid ones are confirmed (stock,
// customer + owner emails, GA4, Meta) exactly as if the browser had returned.
//
//   GET /.netlify/functions/reconcile-payments?secret=<CART_REMINDER_SECRET>   (&dry=1 to preview)
// Run hourly from cron-job.org.
const Razorpay = require("razorpay");
const { createClient } = require("@supabase/supabase-js");
const { findCapturedPayment, settleOrder } = require("./shared/settle-payment");

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

exports.handler = async (event) => {
    const q = event.queryStringParameters || {};
    const secret = process.env.CART_REMINDER_SECRET || process.env.BRIEFING_SECRET;
    if (!secret || q.secret !== secret) return { statusCode: 401, body: "Unauthorised" };
    const dry = q.dry === "1";

    // Leave the last 10 minutes to the customer's browser; stop after 7 days.
    const now = Date.now();
    const newest = new Date(now - 10 * 60 * 1000).toISOString();
    const oldest = new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString();

    const report = { checked: 0, paid: [], unpaid: 0, skipped: [] };
    try {
        const { data: pending, error } = await supabase.from("orders").select("*")
            .eq("status", "pending").eq("payment_method", "online")
            .lt("created_at", newest).gt("created_at", oldest)
            .order("created_at", { ascending: true }).limit(50);
        if (error) throw error;

        const razorpay = new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET });
        for (const order of pending || []) {
            if (!String(order.razorpay_order_id || "").startsWith("order_")) continue;
            report.checked++;
            let payment;
            try { payment = await findCapturedPayment(razorpay, order.razorpay_order_id); }
            catch (e) { report.skipped.push({ id: order.id, why: "razorpay: " + e.message }); continue; }
            if (!payment) { report.unpaid++; continue; }
            if (dry) { report.paid.push({ id: order.id, payment: payment.id, dry: true }); continue; }
            const result = await settleOrder({ supabase, order, payment, event, source: "reconcile" });
            if (result === "paid") report.paid.push({ id: order.id, payment: payment.id });
            else report.skipped.push({ id: order.id, why: result });
        }
        return { statusCode: 200, headers: { "Content-Type": "application/json" }, body: JSON.stringify(report) };
    } catch (e) {
        console.error("[RECONCILE_ERROR]", e.message);
        return { statusCode: 500, body: JSON.stringify({ error: e.message, ...report }) };
    }
};
