const { createClient } = require("@supabase/supabase-js");
const { trackRefund } = require("./shared/ga4");
const { hasArea, adminRole, getTokenFromEvent } = require("./shared/verify-admin-token");
const { logActivity } = require("./shared/admin-users");
const { emailEarnedCoins } = require("./shared/wallet");

async function sendEmail({ to, subject, html }) {
    const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
            Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            from: "The Ritual Co <hello@theritualco.in>",
            reply_to: "theritualcoofficial@gmail.com",
            to, subject, html,
        }),
    });
    if (!res.ok) throw new Error(await res.text());
    return res.json();
}

exports.handler = async (event) => {
    if (event.httpMethod !== "POST") return { statusCode: 405, body: "Method Not Allowed" };

    if (!hasArea(getTokenFromEvent(event), "orders")) {
        return { statusCode: 401, body: "Unauthorized" };
    }

    const { order_id, status, tracking_number, courier, reason, notify } = JSON.parse(event.body);
    if (!order_id || !status) return { statusCode: 400, body: "Missing order_id or status" };
    // Cancelling restocks, cancels the courier booking and can tell the customer a refund is coming: owner only.
    if (status === "cancelled" && adminRole(getTokenFromEvent(event)) !== "owner") {
        return { statusCode: 403, body: JSON.stringify({ error: "Only the owner can cancel orders. Ask Gitika to cancel this one." }) };
    }

    const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

    // Fetch order first — now a single row with an items array covering the
    // whole order, so marking shipped ships everything in one action.
    const { data: order, error: fetchErr } = await supabase
        .from("orders")
        .select("*")
        .eq("id", order_id)
        .single();
    if (fetchErr || !order) return { statusCode: 404, body: "Order not found" };

    // Allowed moves. Anything else is refused so a typo can't put an order in a
    // strange state.
    //   to-ship → shipped                 (normal dispatch; emails the customer)
    //   shipped → delivered | rto | returned
    //   delivered → shipped (undo) | rto
    //   rto → returned (parcel back with us: restocks once) | shipped (undo)
    //   returned → rto | shipped (undo: takes the restocked units back out)
    //   to-ship → cancelled               (before it leaves: restocks, cancels any Delhivery booking)
    const TO_SHIP = ["paid", "cod_unpaid", "gifted"];
    const MOVES = {
        shipped:   [...TO_SHIP, "delivered", "rto", "returned"],
        delivered: ["shipped", "rto"],
        rto:       ["shipped", "delivered", "returned"],
        returned:  ["rto", "shipped"],
        cancelled: [...TO_SHIP],
    };
    const prev = order.status;
    if (prev !== status && !(MOVES[status] || []).includes(prev)) {
        return { statusCode: 400, body: JSON.stringify({ error: `Can't move an order from "${prev}" to "${status}".` }) };
    }
    const isUndo = status === "shipped" && !TO_SHIP.includes(prev);

    const now = new Date().toISOString();
    const updates = { status };
    if (tracking_number) updates.tracking_number = tracking_number;
    if (courier) updates.courier = courier;
    if (status === "shipped" && !isUndo) updates.shipped_at = now;
    if (status === "shipped" && isUndo) { updates.delivered_at = null; updates.rto_at = null; }
    if (status === "delivered") updates.delivered_at = now;
    if (status === "rto" && prev !== "returned") { updates.rto_at = now; updates.delivered_at = null; }
    if (prev === "returned" && status !== "returned") { updates.returned_at = null; }
    if (status === "returned") { updates.returned_at = now; if (!order.rto_at) updates.rto_at = now; }
    if (status === "cancelled") {
        updates.cancelled_at = now;
        updates.cancel_reason = String(reason || "").replace(/[<>]/g, "").trim().slice(0, 200) || null;
    }

    // Cancelling an order that already has a Delhivery booking: cancel the
    // booking first (every box), so nothing gets picked up. If Delhivery says
    // no, the order is left as it is.
    let courierCancelled = [];
    if (status === "cancelled" && prev !== status && order.courier === "Delhivery" && order.tracking_number) {
        const waybills = (order.shipment_boxes && order.shipment_boxes.length ? order.shipment_boxes : [order.tracking_number]).map(String);
        const failed = [];
        for (const wb of waybills) {
            const ok = await cancelDelhivery(wb);
            if (ok) courierCancelled.push(wb); else failed.push(wb);
        }
        if (failed.length) {
            return { statusCode: 502, body: JSON.stringify({ error: `Delhivery wouldn't cancel AWB ${failed.join(", ")}${courierCancelled.length ? ` (cancelled: ${courierCancelled.join(", ")})` : ""}. The order was not cancelled. Cancel it in Delhivery One, then try again.` }) };
        }
    }

    // Units this order took from stock (kits expand to their parts; pre-orders never took stock).
    const stockParts = () => (order.items || []).filter(i => !i.is_preorder).flatMap(i =>
        i.is_kit && Array.isArray(i.kit_components) && i.kit_components.length
            ? i.kit_components.map(c => ({ id: c.product_id, color: c.color, qty: (c.quantity || 1) * (i.quantity || 1) }))
            : [{ id: i.product_id, color: i.color, qty: i.quantity ?? i.qty ?? 1 }]);

    // Event-stock shipments came out of the event pool, not website stock, so a
    // parcel that comes back goes back into the event pool instead (the event
    // rows it created are marked returned). Website stock is never touched.
    const isEventStock = order.payment_method === "event_stock";
    const eventRowIds = () => (order.items || []).map(i => i.event_inventory_id).filter(Boolean);
    const eventRows = async () => {
        const { data } = await supabase.from("event_inventory").select("id, qty_leased, product_name, color").in("id", eventRowIds());
        return data || [];
    };

    // Parcel is back with us → put the units back on the shelf (only once).
    let restocked = [];
    const backToShelf = status === "returned" || status === "cancelled";
    if (isEventStock && backToShelf && !order.restocked_at) {
        for (const r of await eventRows()) {
            const { error } = await supabase.from("event_inventory").update({
                qty_returned: r.qty_leased, qty_damaged: 0, qty_missing: 0, status: "returned",
                date_returned: now.slice(0, 10), return_note: status === "cancelled" ? "Order cancelled before shipping" : "Parcel came back (RTO)",
            }).eq("id", r.id);
            if (error) console.error("[EVENT_POOL_RETURN_ERROR]", r.id, error.message);
            else restocked.push(`${r.product_name} ${r.color} ×${r.qty_leased} (event pool)`);
        }
        updates.restocked_at = now;
    } else if (backToShelf && !order.restocked_at) {
        for (const part of stockParts()) {
            const { error } = await supabase.rpc("restock_item", { p_product_id: part.id, p_color: part.color, p_qty: part.qty });
            if (error) console.error("[RESTOCK_ERROR]", part, error.message);
            else restocked.push(`${part.id} ${part.color || ""} ×${part.qty}`.trim());
        }
        updates.restocked_at = now;
    }

    // "Received back" clicked by mistake → take those units back out of stock.
    let unrestocked = [];
    if (isEventStock && prev === "returned" && status !== "returned" && order.restocked_at) {
        for (const r of await eventRows()) {
            const { error } = await supabase.from("event_inventory").update({
                qty_returned: 0, qty_damaged: 0, qty_missing: 0, status: "out", date_returned: null, return_note: null,
            }).eq("id", r.id);
            if (error) console.error("[EVENT_POOL_UNRETURN_ERROR]", r.id, error.message);
            else unrestocked.push(`${r.product_name} ${r.color} ×${r.qty_leased} (event pool)`);
        }
        updates.restocked_at = null;
    } else if (prev === "returned" && status !== "returned" && order.restocked_at) {
        for (const part of stockParts()) {
            const { error } = await supabase.rpc("unrestock_item", { p_product_id: part.id, p_color: part.color, p_qty: part.qty });
            if (error) console.error("[UNRESTOCK_ERROR]", part, error.message);
            else unrestocked.push(`${part.id} ${part.color || ""} ×${part.qty}`.trim());
        }
        updates.restocked_at = null;
    }

    const { error: updateErr } = await supabase
        .from("orders")
        .update(updates)
        .eq("id", order_id);
    if (updateErr) return { statusCode: 500, body: JSON.stringify({ error: updateErr.message }) };

    // Coins move in the database with the status; email the customer if this
    // delivery just earned them some.
    if (status === "delivered") await emailEarnedCoins(supabase, order_id);

    // GA4: an order that came back or was cancelled is refunded in analytics (once per order).
    if ((status === "rto" || status === "returned" || status === "cancelled") && order.channel !== "event" && order.channel !== "wholesale") {
        await trackRefund(supabase, order);
    }

    // Send shipping email only on a real dispatch (never on an undo)
    if (status === "shipped" && !isUndo && !isEventStock && (order.guest_email || order.customer_email)) {
        const email = order.guest_email || order.customer_email;
        const name = (order.guest_name || order.customer_name || "there").split(" ")[0];
        const amount = (order.amount_paise / 100).toLocaleString("en-IN");
        const items = order.items || [];

        const itemRows = items.map(i =>
            `<tr><td style="color:#a09890;padding:4px 0;">${i.product_name}</td><td style="text-align:right;">${i.weight || ""}${i.weight && i.color ? " · " : ""}${i.color || ""} × ${i.quantity ?? i.qty ?? 1}</td></tr>`
        ).join("");

        const trackingHtml = tracking_number ? `
        <div style="background:#f9f6f2;border-radius:8px;padding:16px 20px;margin:20px 0;">
            <p style="font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:#a09890;margin:0 0 8px;font-family:sans-serif;">Tracking details</p>
            <p style="font-size:14px;color:#1a1714;margin:0 0 4px;font-family:sans-serif;"><strong>${courier || "Courier"}</strong></p>
            <p style="font-size:13px;color:#7a6f68;margin:0;font-family:sans-serif;">Tracking ID: <strong>${tracking_number}</strong></p>
            ${courier === "Delhivery" ? `<p style="margin:12px 0 0;font-family:sans-serif;"><a href="https://www.delhivery.com/track-v2/package/${encodeURIComponent(tracking_number)}" style="display:inline-block;background:#3a3330;color:#fff;text-decoration:none;padding:10px 18px;border-radius:6px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;">Track your parcel</a></p>` : ""}
        </div>` : "";

        await sendEmail({
            to: email,
            subject: "Your order is on its way — The Ritual Co.",
            html: `
            <div style="font-family:Georgia,serif;max-width:560px;margin:0 auto;color:#3a3330;padding:40px 24px;">
                <p style="font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:#a09890;margin:0 0 32px;font-family:sans-serif;">The Ritual Co.</p>
                <h1 style="font-size:24px;font-weight:400;margin:0 0 8px;">It's on its way, ${name}.</h1>
                <p style="font-size:15px;color:#7a6f68;line-height:1.7;margin:0 0 24px;">Your order has been dispatched and is headed to you. Delivery usually takes 2–7 days once shipped.</p>
                <div style="border:0.5px solid #e8e2dc;border-radius:8px;padding:16px 20px;margin:0 0 20px;">
                    <table style="width:100%;font-size:13px;border-collapse:collapse;font-family:sans-serif;">
                        ${itemRows}
                        <tr><td style="color:#a09890;padding:6px 0;border-top:1px solid #e8e2dc;">Amount paid</td><td style="text-align:right;border-top:1px solid #e8e2dc;">₹${amount}</td></tr>
                        <tr><td style="color:#a09890;padding:4px 0;">Delivering to</td><td style="text-align:right;font-size:12px;">${order.shipping_address || "—"}</td></tr>
                    </table>
                </div>
                ${trackingHtml}
                <p style="font-size:13px;color:#7a6f68;line-height:1.7;">Questions? Reply to this email or DM us on <a href="https://instagram.com/theritualco.in" style="color:#3a3330;">Instagram</a>.</p>
                <hr style="border:none;border-top:1px solid #e8e2dc;margin:32px 0 20px;"/>
                <p style="font-size:12px;color:#a09890;margin:0;">— Gitika & the Ritual Co. team</p>
                <p style="font-size:11px;color:#c0b8b0;margin:8px 0 0;font-family:sans-serif;"><a href="https://theritualco.in" style="color:#c0b8b0;">theritualco.in</a></p>
            </div>`,
        }).catch(e => console.error("[SHIPPING_EMAIL_ERROR]", e.message));
    }

    // Tell the customer their order is cancelled (only when asked to).
    let emailed = false;
    const custEmail = order.guest_email || order.customer_email;
    if (status === "cancelled" && prev !== status && notify && custEmail && !isEventStock && order.payment_method !== "creator_gift") {
        const name = (order.guest_name || order.customer_name || "there").split(" ")[0];
        const paidOnline = ["online", "wallet"].includes(order.payment_method) || (order.amount_paid_paise || 0) > 0;
        const itemRows = (order.items || []).map(i =>
            `<tr><td style="color:#a09890;padding:4px 0;">${esc(i.product_name)}</td><td style="text-align:right;">${esc(i.color || "")} × ${i.quantity ?? i.qty ?? 1}</td></tr>`).join("");
        await sendEmail({
            to: custEmail,
            subject: "Your order has been cancelled — The Ritual Co.",
            html: `
            <div style="font-family:Georgia,serif;max-width:560px;margin:0 auto;color:#3a3330;padding:40px 24px;">
                <p style="font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:#a09890;margin:0 0 32px;font-family:sans-serif;">The Ritual Co.</p>
                <h1 style="font-size:24px;font-weight:400;margin:0 0 8px;">Your order has been cancelled.</h1>
                <p style="font-size:15px;color:#7a6f68;line-height:1.7;margin:0 0 24px;">Hi ${esc(name)}, we've cancelled your order below before it was shipped.${paidOnline ? " Your refund is on its way to your original payment method and usually shows up within 5–7 working days." : ""}${Number(order.wallet_redeemed_paise) > 0 ? " Any coins you used are back in your account." : ""}</p>
                <div style="border:0.5px solid #e8e2dc;border-radius:8px;padding:16px 20px;margin:0 0 20px;">
                    <table style="width:100%;font-size:13px;border-collapse:collapse;font-family:sans-serif;">${itemRows}</table>
                </div>
                <p style="font-size:13px;color:#7a6f68;line-height:1.7;">Questions? Reply to this email or DM us on <a href="https://instagram.com/theritualco.in" style="color:#3a3330;">Instagram</a>.</p>
                <hr style="border:none;border-top:1px solid #e8e2dc;margin:32px 0 20px;"/>
                <p style="font-size:12px;color:#a09890;margin:0;">— Gitika & the Ritual Co. team</p>
            </div>`,
        }).then(() => { emailed = true; }).catch(e => console.error("[CANCEL_EMAIL_ERROR]", e.message));
    }

    await logActivity(supabase, event, "order_status", { order_id, status, tracking_number: tracking_number || null });
    return { statusCode: 200, body: JSON.stringify({ success: true, restocked, unrestocked, courier_cancelled: courierCancelled, emailed }) };
};

function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

// Cancel one Delhivery waybill. True when Delhivery accepted the cancellation.
async function cancelDelhivery(waybill) {
    const base = process.env.DELHIVERY_ENV === "staging" ? "https://staging-express.delhivery.com" : "https://track.delhivery.com";
    try {
        const res = await fetch(base + "/api/p/edit", {
            method: "POST",
            headers: { Authorization: `Token ${process.env.DELHIVERY_TOKEN}`, Accept: "application/json", "Content-Type": "application/json" },
            body: JSON.stringify({ waybill: String(waybill), cancellation: "true" }),
        });
        const text = await res.text();
        let data; try { data = JSON.parse(text); } catch { data = { raw: text }; }
        const said = JSON.stringify(data).toLowerCase();
        const ok = res.ok && (data.status === true || data.status === "true" || /cancel/.test(said)) && !/(error|fail|not allowed|cannot)/.test(said);
        if (!ok) console.error("[DELHIVERY_CANCEL]", waybill, res.status, text.slice(0, 500));
        return ok;
    } catch (e) {
        console.error("[DELHIVERY_CANCEL]", waybill, e.message);
        return false;
    }
}