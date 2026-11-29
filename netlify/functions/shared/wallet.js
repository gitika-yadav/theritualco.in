const EARN_WINDOW_DAYS = 60;

function earnedCoinsPaise(earnBasePaise) {
    const coins = Math.round((Number(earnBasePaise) || 0) / 5000);
    return coins > 0 ? coins * 100 : 0;
}

async function finalizeRedemption(supabase, order) {
    if (!order.wallet_redemption_id) return true;
    const { error } = await supabase.rpc("wallet_finalize", {
        p_redemption_id: order.wallet_redemption_id,
        p_order_id: order.id,
    });
    if (error) {
        console.error("Wallet finalize error:", error);
        return false;
    }
    return true;
}

async function creditPurchase(supabase, order) {
    if (!order.user_id || order.wallet_earned_at) return true;

    const amountPaise = earnedCoinsPaise(order.wallet_earn_base_paise);
    const now = Date.now();
    const expiresAt = new Date(now + EARN_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString();

    const { error: creditErr } = await supabase.rpc("wallet_credit", {
        p_user_id: order.user_id,
        p_amount_paise: amountPaise,
        p_expires_at: expiresAt,
        p_source: "purchase",
        p_source_order_id: order.id,
    });
    if (creditErr) {
        console.error("Wallet credit error:", creditErr);
        return false;
    }

    const earnedAt = new Date(now).toISOString();
    const { error: updateErr } = await supabase
        .from("orders")
        .update({ wallet_earned_paise: amountPaise, wallet_earned_at: earnedAt })
        .eq("id", order.id);
    if (updateErr) {
        console.error("Wallet earned update error:", updateErr);
        return false;
    }
    order.wallet_earned_paise = amountPaise;
    order.wallet_earned_at = earnedAt;
    return true;
}

async function reversePurchase(supabase, order) {
    if (!order.user_id || !order.wallet_earned_at) return true;

    const { error: revokeErr } = await supabase.rpc("wallet_revoke", {
        p_user_id: order.user_id,
        p_amount_paise: Number(order.wallet_earned_paise) || 0,
        p_source_order_id: order.id,
    });
    if (revokeErr) {
        console.error("Wallet revoke error:", revokeErr);
        return false;
    }

    const { error: updateErr } = await supabase
        .from("orders")
        .update({ wallet_earned_paise: 0, wallet_earned_at: null })
        .eq("id", order.id);
    if (updateErr) {
        console.error("Wallet earned reset error:", updateErr);
        return false;
    }
    return true;
}

async function restoreRedemption(supabase, order) {
    if (!order.wallet_redemption_id) return true;
    const { error } = await supabase.rpc("wallet_restore", { p_redemption_id: order.wallet_redemption_id });
    if (error) {
        console.error("Wallet restore error:", error);
        return false;
    }
    return true;
}

async function unreverseRedemption(supabase, order) {
    if (!order.wallet_redemption_id) return true;
    const { error } = await supabase.rpc("wallet_unrestore", { p_redemption_id: order.wallet_redemption_id });
    if (error) {
        console.error("Wallet unrestore error:", error);
        return false;
    }
    return true;
}

module.exports = {
    EARN_WINDOW_DAYS,
    earnedCoinsPaise,
    finalizeRedemption,
    creditPurchase,
    reversePurchase,
    restoreRedemption,
    unreverseRedemption,
};
