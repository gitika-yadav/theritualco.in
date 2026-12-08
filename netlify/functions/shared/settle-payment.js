// Marks a pending online order as paid and runs everything a paid order needs
// (stock, emails, GA4, Meta) when the payment is confirmed by Razorpay itself
// rather than by the customer's browser. Used by razorpay-webhook and
// reconcile-payments, so an order is never left "pending" because the
// customer closed the tab or the UPI app didn't hand back to the site.

const { fulfilPaidOrder } = require("./paid-order");

// The first captured payment on a Razorpay order, or null.
async function findCapturedPayment(razorpay, razorpayOrderId) {
    const res = await razorpay.orders.fetchPayments(razorpayOrderId);
    const list = (res && res.items) || [];
    return list.find((p) => p.status === "captured") || null;
}

// Returns "paid" when this call settled the order, or the reason it didn't.
async function settleOrder({ supabase, order, payment, event, source }) {
    if (!order || !payment) return "no_payment";
    if (order.status !== "pending") return "already_" + order.status;
    if (payment.status !== "captured") return "not_captured";
    if (payment.order_id && payment.order_id !== order.razorpay_order_id) return "order_mismatch";
    if (Number(payment.amount) !== Number(order.amount_paise)) {
        console.error("[SETTLE_AMOUNT_MISMATCH]", order.id, payment.id, payment.amount, order.amount_paise);
        return "amount_mismatch";
    }

    // Same guard as verify-payment: only the first caller to flip pending → paid
    // takes stock and sends the emails.
    const { data: updated, error } = await supabase
        .from("orders")
        .update({ razorpay_payment_id: payment.id, status: "paid" })
        .eq("id", order.id)
        .eq("status", "pending")
        .select("id");
    if (error) throw error;
    if (!updated || !updated.length) return "already_paid";

    console.log("[SETTLED]", source || "server", order.id, payment.id);
    await fulfilPaidOrder({
        supabase, event,
        order: { ...order, razorpay_payment_id: payment.id, status: "paid" },
        paymentId: payment.id,
        customerEmail: order.guest_email || payment.email,
        customerName: order.guest_name,
        meta: null,
    });
    return "paid";
}

module.exports = { findCapturedPayment, settleOrder };
