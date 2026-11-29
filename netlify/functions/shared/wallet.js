// Coins wallet helpers. The money rules live in the database
// (supabase/migrations/20261130_wallet_coins.sql): a trigger on orders applies,
// returns and earns coins as the order status changes. These helpers only
// reserve coins at checkout and send the "coins credited" email.

const EARN_WINDOW_DAYS = 60;
const RAZORPAY_MIN_PAISE = 100;

// 2% in whole rupees, same rounding as public.wallet_coins_for().
function earnedCoinsPaise(earnBasePaise) {
    const coins = Math.round((Number(earnBasePaise) || 0) / 5000);
    return coins > 0 ? coins * 100 : 0;
}

const COD_FEE_PAISE = 9900;

// How coins apply to a bill. Kept identical to planCoins() in checkout.html.
//   * coins cover the products → paid with coins, no COD fee;
//   * otherwise they come off the bill (COD fee included), leaving at least
//     ₹1 to pay online (Razorpay's minimum).
// Coins are earned on what is paid for the products (not the COD fee or coins).
function planCoins(goodsPaise, wantsCod, availablePaise) {
    const goods = Math.max(0, Math.round(Number(goodsPaise) || 0));
    const available = Math.max(0, Math.floor(Number(availablePaise) || 0));
    let isCod = !!wantsCod;
    let coins = 0;
    if (available > 0 && available >= goods) {
        isCod = false;
        coins = goods;
    } else if (available > 0) {
        const bill = goods + (isCod ? COD_FEE_PAISE : 0);
        coins = isCod ? Math.min(available, bill) : Math.max(0, Math.min(available, bill - RAZORPAY_MIN_PAISE));
    }
    const fee = isCod ? COD_FEE_PAISE : 0;
    const payable = goods + fee - coins;
    return {
        coins_paise: coins,
        cod: isCod,
        cod_fee_paise: fee,
        payable_paise: payable,
        earn_paise: earnedCoinsPaise(payable - fee),
        paid_with_coins: coins > 0 && payable === 0,
    };
}

async function walletSummary(supabase, userId) {
    const { data, error } = await supabase.rpc("wallet_summary", { p_user_id: userId });
    if (error) throw error;
    const row = Array.isArray(data) ? (data[0] || {}) : (data || {});
    return {
        available_paise: Number(row.available_paise) || 0,
        expiring_soon_paise: Number(row.expiring_soon_paise) || 0,
        expiring_soon_at: row.expiring_soon_at || null,
    };
}

// Reserve exactly amountPaise for a checkout. Returns { id, amount_paise }, or
// null when the balance can't cover it (anything partly reserved is released).
async function reserveCoins(supabase, userId, amountPaise) {
    const want = Math.max(0, Math.floor(Number(amountPaise) || 0));
    if (want <= 0) return null;
    const { data, error } = await supabase.rpc("wallet_redeem", { p_user_id: userId, p_amount_paise: want });
    if (error) throw error;
    const row = Array.isArray(data) ? (data[0] || {}) : (data || {});
    const got = { id: row.redemption_id || null, amount_paise: Number(row.redeemed_paise) || 0 };
    if (!got.id || got.amount_paise < want) {
        await releaseCoins(supabase, got);
        return null;
    }
    return got;
}

async function releaseCoins(supabase, redemption) {
    if (!redemption || !redemption.id) return;
    const { error } = await supabase.rpc("wallet_release", { p_redemption_id: redemption.id });
    if (error) console.error("[WALLET_RELEASE_ERROR]", error.message || error);
}

// After a status change: if the order has just earned coins, email the
// customer once. Safe to call for any order, any number of times.
async function emailEarnedCoins(supabase, orderId, fallback) {
    if (!orderId) return false;
    try {
        const { data: order, error } = await supabase
            .from("orders").select("*").eq("id", orderId).single();
        if (error || !order) return false;
        if (!(Number(order.wallet_earned_paise) > 0) || !order.wallet_earned_at || order.wallet_credit_emailed_at) return false;

        // Claim the email so two callers can't both send it.
        const { data: claimed, error: claimErr } = await supabase
            .from("orders")
            .update({ wallet_credit_emailed_at: new Date().toISOString() })
            .eq("id", orderId).is("wallet_credit_emailed_at", null)
            .select("id");
        if (claimErr || !claimed || !claimed.length) return false;

        const { data: lot } = await supabase
            .from("wallet_credit_lots").select("expires_at")
            .eq("source", "purchase").eq("source_order_id", orderId).maybeSingle();
        const expiresAt = (lot && lot.expires_at)
            || new Date(new Date(order.wallet_earned_at).getTime() + EARN_WINDOW_DAYS * 86400000).toISOString();

        const { sendCoinsCreditedEmail } = require("./coins-email");
        const sent = await sendCoinsCreditedEmail(supabase, order, Number(order.wallet_earned_paise), expiresAt, fallback);
        if (!sent) {
            await supabase.from("orders").update({ wallet_credit_emailed_at: null }).eq("id", orderId);
        }
        return sent;
    } catch (e) {
        console.error("[WALLET_EMAIL_ERROR]", e.message);
        return false;
    }
}

module.exports = {
    EARN_WINDOW_DAYS,
    RAZORPAY_MIN_PAISE,
    earnedCoinsPaise,
    COD_FEE_PAISE,
    planCoins,
    walletSummary,
    reserveCoins,
    releaseCoins,
    emailEarnedCoins,
};
