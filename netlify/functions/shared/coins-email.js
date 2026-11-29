const { earnedCoinsPaise, EARN_WINDOW_DAYS } = require("./wallet");

const SITE = "https://theritualco.in";

const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const rupees = (paise) => "₹" + (Number(paise || 0) / 100).toLocaleString("en-IN");
const niceDate = (value) => new Date(value).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" });

function firstName(name) {
    const first = String(name || "").trim().split(/\s+/)[0] || "";
    return first ? first.charAt(0).toUpperCase() + first.slice(1) : "there";
}

function shell(title, greeting, body, note) {
    return `<div style="font-family:Georgia,serif;max-width:560px;margin:0 auto;color:#3a3330;padding:40px 24px;">
<p style="font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:#a09890;margin:0 0 32px;font-family:Helvetica,Arial,sans-serif;">The Ritual Co.</p>
<h1 style="font-size:26px;font-weight:400;margin:0 0 10px;">${title}</h1>
<p style="font-size:15px;line-height:1.6;color:#7a6f68;margin:0 0 24px;">${greeting}</p>
<div style="border:1px solid #e8e2dc;border-radius:10px;padding:20px 24px;margin-bottom:28px;background:#fff;">
<table style="width:100%;border-collapse:collapse;font-family:Helvetica,Arial,sans-serif;font-size:13px;">
${body}
</table>
</div>
<p style="font-size:13px;line-height:1.7;color:#7a6f68;margin:0 0 24px;">${note}</p>
<a href="${SITE}/account/orders" style="display:block;text-align:center;background:#3a3330;color:#fff;text-decoration:none;padding:16px;border-radius:8px;font-family:Helvetica,Arial,sans-serif;font-size:12px;letter-spacing:.12em;text-transform:uppercase;">View your coins</a>
<p style="font-size:13px;color:#3a3330;margin:28px 0 0;">— Gitika &amp; the Ritual Co. team</p>
<hr style="border:none;border-top:1px solid #e8e2dc;margin:32px 0 20px;">
<p style="font-size:11px;color:#c0b8b0;margin:0;font-family:Helvetica,Arial,sans-serif;">The Ritual Co. · <a href="${SITE}" style="color:#c0b8b0;">theritualco.in</a></p>
</div>`;
}

function coinsCreditedHtml(name, coinsPaise, expiresAt) {
    const body = `<tr><td style="color:#a09890;padding:6px 0;">Coins credited</td><td style="text-align:right;font-weight:600;">${rupees(coinsPaise)}</td></tr>
<tr><td style="color:#a09890;padding:6px 0;border-top:1px solid #e8e2dc;">Use them until</td><td style="text-align:right;border-top:1px solid #e8e2dc;">${niceDate(expiresAt)}</td></tr>`;
    return shell(
        "Coins added to your account.",
        `Hi ${esc(firstName(name))}, thank you for your order. We've added your coins as a little thank-you.`,
        body,
        `Your coins are ready to spend on your next order. They stay in your account for ${EARN_WINDOW_DAYS} days and expire on ${niceDate(expiresAt)}. There's nothing to activate — just tick “Use my coins” at checkout.`
    );
}

function coinsExpiringHtml(name, coinsPaise, expiresAt) {
    const body = `<tr><td style="color:#a09890;padding:6px 0;">Coins expiring</td><td style="text-align:right;font-weight:600;">${rupees(coinsPaise)}</td></tr>
<tr><td style="color:#a09890;padding:6px 0;border-top:1px solid #e8e2dc;">Expiry date</td><td style="text-align:right;border-top:1px solid #e8e2dc;">${niceDate(expiresAt)}</td></tr>`;
    return shell(
        "Your coins are expiring soon.",
        `Hi ${esc(firstName(name))}, a reminder that the coins from your recent purchase are about to expire.`,
        body,
        "You can use them on your next order — just sign in, tick “Use my coins” at checkout, and we'll take them off your total. They can't be extended, so please use them before they're gone."
    );
}

async function customerForOrder(supabase, order, fallback) {
    const given = fallback || {};
    let email = given.email || order.guest_email || order.customer_email || "";
    let name = given.name || order.guest_name || order.customer_name || "";

    if (order.user_id) {
        try {
            const { data, error } = await supabase.auth.admin.getUserById(order.user_id);
            if (!error && data && data.user) {
                const meta = data.user.user_metadata || {};
                if (!email) email = data.user.email || "";
                if (!name) name = meta.full_name || meta.name || String(data.user.email || "").split("@")[0];
            }
        } catch (e) {
            console.error("[COINS_CUSTOMER_LOOKUP_ERROR]", e.message);
        }
    }

    return { email, name };
}

async function deliver(to, subject, html) {
    if (!to || !process.env.RESEND_API_KEY) return false;
    try {
        const res = await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
            body: JSON.stringify({
                from: "The Ritual Co. <orders@theritualco.in>",
                reply_to: "theritualcoofficial@gmail.com",
                to,
                subject,
                html,
            }),
        });
        if (!res.ok) {
            console.error("[COINS_EMAIL_ERROR]", res.status, await res.text());
            return false;
        }
        return true;
    } catch (e) {
        console.error("[COINS_EMAIL_ERROR]", e.message);
        return false;
    }
}

async function sendCoinsCreditedEmail(supabase, order, fallback) {
    const coinsPaise = earnedCoinsPaise(order.wallet_earn_base_paise);
    if (!coinsPaise || !order.wallet_earned_at) return false;
    const customer = await customerForOrder(supabase, order, fallback);
    const expiresAt = new Date(new Date(order.wallet_earned_at).getTime() + EARN_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString();
    return deliver(
        customer.email,
        "You've earned coins ✦ The Ritual Co.",
        coinsCreditedHtml(customer.name, coinsPaise, expiresAt)
    );
}

async function sendCoinsExpiringEmail(to, name, coinsPaise, expiresAt) {
    return deliver(
        to,
        "Your coins expire soon ✦ The Ritual Co.",
        coinsExpiringHtml(name, coinsPaise, expiresAt)
    );
}

module.exports = {
    EARN_WINDOW_DAYS,
    coinsCreditedHtml,
    coinsExpiringHtml,
    customerForOrder,
    sendCoinsCreditedEmail,
    sendCoinsExpiringEmail,
};
