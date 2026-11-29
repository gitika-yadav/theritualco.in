const crypto = require("crypto");
const { fulfilPaidOrder } = require("./shared/paid-order");
const { createClient } = require("@supabase/supabase-js");

const supabase = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_KEY
);

exports.handler = async (event) => {
    if (event.httpMethod !== "POST") {
        return { statusCode: 405, body: "Method Not Allowed" };
    }

    try {
        const {
            razorpay_order_id,
            razorpay_payment_id,
            razorpay_signature,
            internal_order_id,
            customer_name,
            customer_email,
            meta,
        } = JSON.parse(event.body);

        // ── Verify Razorpay signature ─────────────────────
        const expectedSig = crypto
            .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
            .update(`${razorpay_order_id}|${razorpay_payment_id}`)
            .digest("hex");

        if (expectedSig !== razorpay_signature) {
            return {
                statusCode: 400,
                body: JSON.stringify({ success: false, error: "Invalid signature" }),
            };
        }

        // ── Fetch the order ────────────────────────────
        // .single() is correct again: one razorpay_order_id = one order row,
        // items live inside order.items (JSONB array).
        const { data: order, error: fetchErr } = await supabase
            .from("orders")
            .select("*")
            .eq("razorpay_order_id", razorpay_order_id)
            .single();

        if (fetchErr || !order) {
            return {
                statusCode: 404,
                body: JSON.stringify({ success: false, error: "Order not found" }),
            };
        }

        // A second call for the same payment (retry, double tab) must not
        // take stock or send the emails twice.
        if (order.status !== "pending") {
            return { statusCode: 200, body: JSON.stringify({ success: true, order_id: order.id }) };
        }

        // ── Mark order as paid (the database applies any coins used) ──────
        const { data: updated, error: updateErr } = await supabase
            .from("orders")
            .update({
                razorpay_payment_id,
                razorpay_signature,
                status: "paid",
            })
            .eq("id", order.id)
            .eq("status", "pending")
            .select("id");

        if (updateErr) {
            console.error("Order update error:", updateErr);
            return {
                statusCode: 500,
                body: JSON.stringify({ success: false, error: "Could not update order" }),
            };
        }
        if (!updated || !updated.length) {
            return { statusCode: 200, body: JSON.stringify({ success: true, order_id: order.id }) };
        }

        await fulfilPaidOrder({
            supabase, event,
            order: { ...order, razorpay_payment_id, status: "paid" },
            paymentId: razorpay_payment_id,
            customerEmail: customer_email,
            customerName: customer_name,
            meta,
        });

        return {
            statusCode: 200,
            body: JSON.stringify({ success: true, order_id: order.id }),
        };
    } catch (err) {
        console.error(err);
        return {
            statusCode: 500,
            body: JSON.stringify({ success: false, error: err.message }),
        };
    }
};
