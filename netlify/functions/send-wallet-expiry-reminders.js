const { createClient } = require("@supabase/supabase-js");
const { sendCoinsExpiringEmail, customerForOrder } = require("./shared/coins-email");
const { walletSummary } = require("./shared/wallet");

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

const REMIND_WITHIN_DAYS = 10;
const BATCH = 500;
const DAY_MS = 24 * 60 * 60 * 1000;

exports.handler = async (event) => {
    if (!["GET", "POST"].includes(event.httpMethod)) {
        return { statusCode: 405, body: "Method Not Allowed" };
    }

    const query = event.queryStringParameters || {};
    const secret = process.env.CART_REMINDER_SECRET || process.env.BRIEFING_SECRET;
    if (!secret || query.secret !== secret) {
        return { statusCode: 401, body: "Unauthorised" };
    }
    const dryRun = query.dry === "1";

    try {
        const now = Date.now();
        const { data: lots, error } = await supabase
            .from("wallet_credit_lots")
            .select("id,user_id,amount_paise,consumed_paise,expires_at")
            .is("reminded_at", null)
            .gt("expires_at", new Date(now).toISOString())
            .lte("expires_at", new Date(now + REMIND_WITHIN_DAYS * DAY_MS).toISOString())
            .order("expires_at", { ascending: true })
            .limit(BATCH);
        if (error) throw error;

        const groups = new Map();
        for (const lot of lots || []) {
            const remaining = (Number(lot.amount_paise) || 0) - (Number(lot.consumed_paise) || 0);
            if (remaining <= 0) continue;
            if (!groups.has(lot.user_id)) {
                groups.set(lot.user_id, { coinsPaise: 0, expiresAt: lot.expires_at, ids: [] });
            }
            const group = groups.get(lot.user_id);
            group.coinsPaise += remaining;
            if (new Date(lot.expires_at) < new Date(group.expiresAt)) group.expiresAt = lot.expires_at;
            group.ids.push(lot.id);
        }

        const report = { due: groups.size, sent: [], skipped: [] };
        for (const [userId, group] of groups) {
            // Don't promise more than they can actually spend right now.
            const { available_paise } = await walletSummary(supabase, userId);
            group.coinsPaise = Math.min(group.coinsPaise, available_paise);
            if (group.coinsPaise <= 0) {
                report.skipped.push({ user_id: userId, why: "nothing spendable" });
                continue;
            }
            const customer = await customerForOrder(supabase, { user_id: userId });
            if (!customer.email) {
                report.skipped.push({ user_id: userId, why: "no email on file" });
                continue;
            }

            if (!dryRun) {
                const sent = await sendCoinsExpiringEmail(customer.email, customer.name, group.coinsPaise, group.expiresAt);
                if (!sent) {
                    report.skipped.push({ user_id: userId, why: "email failed" });
                    continue;
                }
                const { error: markErr } = await supabase
                    .from("wallet_credit_lots")
                    .update({ reminded_at: new Date().toISOString() })
                    .in("id", group.ids)
                    .is("reminded_at", null);
                if (markErr) console.error("[WALLET_REMINDER_MARK_ERROR]", markErr.message);
            }

            report.sent.push({ email: customer.email, coins_paise: group.coinsPaise, expires_at: group.expiresAt });
        }

        return {
            statusCode: 200,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ dryRun, ...report }),
        };
    } catch (err) {
        console.error("send-wallet-expiry-reminders:", err);
        return { statusCode: 500, body: JSON.stringify({ error: err.message }) };
    }
};
