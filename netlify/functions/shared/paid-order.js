// Everything that happens once an order is paid: analytics, stock, the
// customer's confirmation, the owner's "new order" email and the sheet row.
// Used by verify-payment (Razorpay) and create-order (orders paid fully with coins).

const { giftLinkBlock } = require("./gift-link");
const { trackPurchase, isProdHost } = require("./ga4");
const { sendPurchase } = require("./meta-capi");
const { prepaidOwnerEmail } = require("./owner-email");

const rupees = (paise) => "₹" + ((Number(paise) || 0) / 100).toLocaleString("en-IN");

async function fulfilPaidOrder({ supabase, event, order, paymentId, customerEmail, customerName, meta }) {
    const items = order.items || [];
    const emailTo = customerEmail || order.guest_email;
    const emailName = customerName || order.guest_name;

    // ── GA4: server-side purchase (counted even if the customer closes the tab) ──
    await trackPurchase(supabase, { ...order, status: "paid" });

    // ── Meta Conversions API (same event_id as the browser Pixel) ──
    if (!order.ga_skip && isProdHost(event)) {
        const m = (meta && typeof meta === "object") ? meta : {};
        await sendPurchase({
            eventId: paymentId, value: (order.amount_paise || 0) / 100, items,
            email: emailTo, phone: order.guest_phone,
            name: emailName, address: order.shipping_address,
            fbp: m.fbp, fbc: m.fbc, sourceUrl: m.source_url, headers: event.headers,
            externalId: (m.xid && /^[a-f0-9]{32}$/.test(m.xid)) ? m.xid : emailTo,
        });
    }

    // ── Increment inventory sold count — once per line item, per colour ───
    for (const item of items) {
        if (item.is_preorder) continue; // no stock to take yet — fulfilled at restock
        if (item.is_kit) {
            for (const comp of item.kit_components) {
                const { error: invErr } = await supabase.rpc("increment_sold", {
                    p_product_id: comp.product_id,
                    p_color:      comp.color,
                    p_qty:        (comp.quantity || 1) * (item.quantity ?? item.qty ?? 1),
                });
                if (invErr) console.error("Kit component inventory increment error:", invErr, comp.product_id, comp.color);
            }
        } else {
            const { data: ok, error: invErr } = await supabase.rpc("increment_sold", {
                p_product_id: item.product_id,
                p_color:      item.color,
                p_qty:        (item.quantity ?? item.qty ?? 1),
            });
            if (invErr) console.error("Inventory increment error:", invErr, item.product_id, item.color);
            else if (ok === false) {
                // Payment succeeded but stock was already gone (race/last unit).
                // Flag loudly so it can be resolved manually.
                console.error("OVERSOLD: paid order exceeded stock", item.product_id, item.color, "order", order.id);
            }
        }
    }

    // ── Customer confirmation ────────────
    if (emailTo && process.env.RESEND_API_KEY) {
        await sendConfirmationEmail({ to: emailTo, name: emailName, order, payment_id: paymentId })
            .catch((e) => console.error("[PAID_EMAIL_CUSTOMER_ERROR]", e.message));
    }

    // ── Owner notification (same as the COD "New order" email) ──
    if (process.env.RESEND_API_KEY) {
        try {
            const mail = prepaidOwnerEmail({ ...order, status: "paid" }, paymentId);
            await fetch("https://api.resend.com/emails", {
                method: "POST",
                headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
                body: JSON.stringify({ from: "The Ritual Co. <orders@theritualco.in>", ...mail }),
            }).then(r => { if (!r.ok) console.error("[PAID_EMAIL_OWNER_ERROR]", r.status); });
        } catch (e) { console.error("[PAID_EMAIL_OWNER_ERROR]", e.message); }
    }

    // ── Also log to Google Sheet (one row per line item) ──
    const sheetUrl = process.env.GOOGLE_SHEET_URL;
    if (sheetUrl) {
        for (const item of items) {
            await fetch(sheetUrl, {
                method: "POST",
                body: JSON.stringify({
                    name: emailName,
                    email: emailTo,
                    phone: order.guest_phone || "",
                    address: order.shipping_address,
                    color: item.color,
                    product: item.product_name,
                    weight: item.weight,
                    amount: (item.unit_paise * (item.quantity ?? item.qty ?? 1)) / 100,
                    paymentId,
                    orderId: order.razorpay_order_id,
                }),
            }).catch((e) => console.error("Sheet log failed:", e));
        }
    }
}

async function sendConfirmationEmail({ to, name, order, payment_id }) {
    const items = order.items || [];
    const itemRows = items.map(i =>
        `<tr><td style="color:#a09890;padding:6px 0;">${i.product_name}</td><td style="text-align:right;">${i.weight || ""}${i.weight && i.color ? " · " : ""}${i.color || ""} × ${i.quantity ?? i.qty ?? 1}</td></tr>`
    ).join("");
    const coinsPaise = Number(order.wallet_redeemed_paise) || 0;
    const coinsRow = coinsPaise > 0
        ? `<tr><td style="color:#a09890;padding-top:10px;border-top:1px solid #e8e2dc;">Coins used</td><td style="text-align:right;padding-top:10px;border-top:1px solid #e8e2dc;">−${rupees(coinsPaise)}</td></tr>`
        : "";
    const paidWithCoins = order.payment_method === "wallet";

    const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
            Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            from: "The Ritual Co. <orders@theritualco.in>",
            to,
            subject: "Your order is confirmed ✦ The Ritual Co.",
            html: `
<div style="font-family: Georgia, serif; max-width: 560px; margin: 0 auto; color: #3a3330; padding: 40px 24px;">
<p style="font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase; color: #a09890; margin: 0 0 32px;">The Ritual Co.</p>
<h1 style="font-size: 24px; font-weight: 400; margin: 0 0 8px;">Order confirmed.</h1>
<p style="font-size: 15px; color: #7a6f68; margin: 0 0 32px;">Thank you, ${name}. Your order is reserved.</p>
<div style="border: 1px solid #e8e2dc; border-radius: 10px; padding: 20px 24px; margin-bottom: 32px;">
<table style="width: 100%; font-size: 13px; border-collapse: collapse;">
${itemRows}
${coinsRow}
<tr><td style="color:#a09890;padding-top:10px;border-top:1px solid #e8e2dc;">Amount paid</td><td style="text-align:right;font-weight:500;padding-top:10px;border-top:1px solid #e8e2dc;">${rupees(order.amount_paise)}</td></tr>
${paidWithCoins ? "" : `<tr><td style="color: #a09890; padding: 4px 0;">Payment ID</td><td style="text-align: right; font-size: 11px; color: #a09890;">${payment_id}</td></tr>`}
</table>
</div>
${giftLinkBlock(order)}
<p style="font-size: 13px; color: #7a6f68; line-height: 1.7; margin: 0 0 24px;">
We'll send you a shipping notification with tracking details once your order is dispatched.
For any questions, reply to this email or WhatsApp us.
</p>
<p style="font-size: 13px; color: #a09890; margin: 0;">— Gitika &amp; the Ritual Co. team</p>
<hr style="border: none; border-top: 1px solid #e8e2dc; margin: 32px 0;">
<p style="font-size: 11px; color: #c0b8b0; margin: 0;">
The Ritual Co. · <a href="https://theritualco.in" style="color: #c0b8b0;">theritualco.in</a>
</p>
</div>
`,
        }),
    });
    if (!res.ok) throw new Error("Resend " + res.status);
}

module.exports = { fulfilPaidOrder };
