// Razorpay → site, the moment a payment is captured. Confirms orders even when
// the customer's browser never returns to the checkout page.
//
// Razorpay Dashboard → Settings → Webhooks → Add:
//   URL:    https://theritualco.in/.netlify/functions/razorpay-webhook
//   Events: payment.captured, order.paid
//   Secret: any long random string, also saved in Netlify as RAZORPAY_WEBHOOK_SECRET
const crypto = require("crypto");
const { createClient } = require("@supabase/supabase-js");
const { settleOrder } = require("./shared/settle-payment");

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

function validSignature(raw, sig, secret) {
    if (!secret || !sig) return false;
    const expected = crypto.createHmac("sha256", secret).update(raw).digest("hex");
    const a = Buffer.from(expected), b = Buffer.from(String(sig));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

exports.handler = async (event) => {
    if (event.httpMethod !== "POST") return { statusCode: 405, body: "Method Not Allowed" };
    const raw = event.isBase64Encoded ? Buffer.from(event.body || "", "base64").toString("utf8") : (event.body || "");
    const h = event.headers || {};
    const sig = h["x-razorpay-signature"] || h["X-Razorpay-Signature"];
    if (!validSignature(raw, sig, process.env.RAZORPAY_WEBHOOK_SECRET)) {
        return { statusCode: 401, body: "Invalid signature" };
    }

    let body;
    try { body = JSON.parse(raw); } catch { return { statusCode: 400, body: "Bad JSON" }; }
    if (!["payment.captured", "order.paid"].includes(body.event)) return { statusCode: 200, body: "ignored" };

    const payment = body.payload && body.payload.payment && body.payload.payment.entity;
    if (!payment || !payment.order_id) return { statusCode: 200, body: "no payment" };

    try {
        const { data: order, error } = await supabase.from("orders").select("*")
            .eq("razorpay_order_id", payment.order_id).maybeSingle();
        if (error) throw error;
        // Not one of our shop orders (e.g. an event booking) — nothing to do here.
        if (!order) return { statusCode: 200, body: "no order" };
        const result = await settleOrder({ supabase, order, payment, event, source: "webhook" });
        return { statusCode: 200, body: result };
    } catch (e) {
        console.error("[WEBHOOK_ERROR]", e.message);
        // 500 makes Razorpay retry later.
        return { statusCode: 500, body: "error" };
    }
};
