const { createClient } = require("@supabase/supabase-js");
const { adminRole, hasArea, getTokenFromEvent } = require("./shared/verify-admin-token");

// Staff see orders from the last 30 days plus anything still in progress, and only
// what they need to pack, ship and collect COD. Not the full customer history or
// payment / analytics / coins details.
const STAFF_DAYS = 30;
const OPEN_STATUSES = ["paid", "cod_unpaid", "gifted", "shipped", "rto"];
const STAFF_HIDDEN = ["user_id", "razorpay_payment_id", "razorpay_signature", "ga_client_id", "ga_session_id",
    "ga_skip", "ga_purchase_sent_at", "ga_refund_sent_at", "wallet_redeemed_paise", "wallet_earn_base_paise",
    "wallet_earned_paise", "wallet_redemption_id", "wallet_earned_at", "wallet_credit_emailed_at", "gift_token"];

function forStaff(orders) {
    const since = Date.now() - STAFF_DAYS * 24 * 60 * 60 * 1000;
    return orders
        .filter(o => new Date(o.created_at).getTime() >= since || OPEN_STATUSES.includes(o.status))
        .map(o => { const c = { ...o }; STAFF_HIDDEN.forEach(k => delete c[k]); return c; });
}

exports.handler = async (event) => {
    const token = getTokenFromEvent(event);
    const role = adminRole(token);
    if (!role || !hasArea(token, "orders")) {
        return { statusCode: 401, body: "Unauthorized" };
    }

    const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

    const { data, error } = await supabase
        .from("orders")
        .select("*")
        .order("created_at", { ascending: false });

    if (error) return { statusCode: 500, body: JSON.stringify({ error: error.message }) };

    const orders = role === "owner" ? data : forStaff(data || []);
    return { statusCode: 200, body: JSON.stringify({ orders, role }) };
};