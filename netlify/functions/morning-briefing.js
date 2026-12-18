// netlify/functions/morning-briefing.js
// Morning briefing agent — orders that need attention, what to pack, money
// owed, low stock, unpaid carts and compliance deadlines (logic in shared/briefing.js)
// Sends a daily digest email to theritualcoofficial@gmail.com via Resend
// Triggered externally by cron-job.org at 7:00 AM IST daily

const https = require("https");
const { buildBriefing } = require("./shared/briefing");

// ── CONFIG ────────────────────────────────────────────────────────────────────
const TO_EMAILS = [
    "theritualcoofficial@gmail.com",
];
const FROM_EMAIL = "hello@theritualco.in";
const FROM_NAME = "The Ritual Co";

// ── COMPLIANCE DEADLINES ──────────────────────────────────────────────────────
// Now pulled live from Supabase `compliance_tasks` — same table admin/compliance.html
// reads and writes via netlify/functions/compliance.js. No more static array to
// keep in sync by hand.
async function getComplianceTasks() {
    const url = new URL(`${process.env.SUPABASE_URL}/rest/v1/compliance_tasks`);
    url.searchParams.set("select", "task_key,name,badge,done,deadline,sort_order");
    url.searchParams.set("done", "eq.false"); // only incomplete tasks matter for the briefing
    url.searchParams.set("order", "sort_order.asc");

    const res = await request({
        hostname: new URL(process.env.SUPABASE_URL).hostname,
        path: url.pathname + url.search,
        method: "GET",
        headers: {
            apikey: process.env.SUPABASE_SERVICE_KEY,
            Authorization: `Bearer ${process.env.SUPABASE_SERVICE_KEY}`,
            "Content-Type": "application/json",
        },
    });

    if (res.status !== 200) return [];
    try { return JSON.parse(res.body); } catch { return []; }
}

// ── HELPERS ───────────────────────────────────────────────────────────────────
function request(options, body) {
    return new Promise((resolve, reject) => {
        const req = https.request(options, (res) => {
            let data = "";
            res.on("data", (chunk) => (data += chunk));
            res.on("end", () => resolve({ status: res.statusCode, body: data }));
        });
        req.on("error", reject);
        if (body) req.write(body);
        req.end();
    });
}

// One GET against the Supabase REST API; returns [] on any error so a single
// failing table never stops the briefing from going out.
async function supabaseGet(table, params) {
    const url = new URL(`${process.env.SUPABASE_URL}/rest/v1/${table}`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const res = await request({
        hostname: url.hostname,
        path: url.pathname + url.search,
        method: "GET",
        headers: {
            apikey: process.env.SUPABASE_SERVICE_KEY,
            Authorization: `Bearer ${process.env.SUPABASE_SERVICE_KEY}`,
            "Content-Type": "application/json",
        },
    });
    if (res.status !== 200) {
        console.error(`briefing: ${table} failed`, res.status, res.body);
        return [];
    }
    try { return JSON.parse(res.body); } catch { return []; }
}

const getOrders = () => supabaseGet("orders", {
    select: "id,status,channel,created_at,updated_at,shipped_at,delivered_at,guest_name,guest_email,guest_phone,items,amount_paise,amount_paid_paise,payment_method,courier,tracking_number,delivery_status,delivery_checked_at,is_gift",
    status: "not.in.(cancelled,failed)",
    created_at: `gte.${new Date(Date.now() - 365 * 24 * 3600 * 1000).toISOString()}`,
    order: "created_at.asc",
    limit: "2000",
});
const getInventory = () => supabaseGet("inventory", {
    select: "product_id,product_name,color,stock,sold,active",
    active: "eq.true",
});
const getCarts = () => supabaseGet("checkout_sessions", {
    select: "name,email,phone,total,token,created_at,reminded_at,converted_at",
    converted_at: "is.null",
    created_at: `gte.${new Date(Date.now() - 72 * 3600 * 1000).toISOString()}`,
    order: "created_at.desc",
});

function formatCurrency(amount) {
    return "₹" + Number(amount).toLocaleString("en-IN", { maximumFractionDigits: 0 });
}

const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// ── EMAIL TEMPLATE ─────────────────────────────────────────────────────────────
const H2 = 'style="font-size:13px;font-weight:600;color:#6b6660;text-transform:uppercase;letter-spacing:0.08em;margin:0 0 12px"';
const TD = 'style="padding:9px 12px;border-bottom:1px solid #f0ede8;font-size:13px;color:#1a1814;vertical-align:top"';
const TDM = 'style="padding:9px 12px;border-bottom:1px solid #f0ede8;font-size:12px;color:#6b6660;vertical-align:top"';
const TH = 'style="padding:8px 12px;text-align:left;font-size:11px;color:#6b6660;font-weight:500"';
const TABLE = 'width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #ece8df;border-radius:8px;overflow:hidden"';
const tag = (text, bg, fg) => `<span style="background:${bg};color:${fg};font-size:11px;padding:2px 7px;border-radius:4px;font-weight:500;white-space:nowrap">${text}</span>`;
const section = (title, body) => `<tr><td style="padding:28px 32px 0"><h2 ${H2}>${title}</h2>${body}</td></tr>`;
const empty = text => `<p style="color:#888;font-size:14px;margin:0">${text}</p>`;
const stat = (label, value, sub) => `<td style="background:#f2efe9;border-radius:8px;padding:14px 16px;width:32%;vertical-align:top">
            <p style="margin:0;font-size:11px;color:#6b6660;text-transform:uppercase;letter-spacing:0.08em">${label}</p>
            <p style="margin:4px 0 0;font-size:22px;font-weight:500;color:#1a1814">${value}</p>
            ${sub ? `<p style="margin:2px 0 0;font-size:11px;color:#6b6660">${sub}</p>` : ""}
        </td>`;

function buildEmail(b, complianceTasks, todayStr) {
    const urgentCompliance = complianceTasks.filter(t => t.badge === "urgent");
    const upcomingDeadlines = complianceTasks.filter(t => t.badge === "warn" && t.deadline);
    const y = b.yesterday;

    const flagsHtml = b.flags.length === 0
        ? empty("Nothing stuck. Every paid order is moving.")
        : b.flags.map(f => `
        <div style="display:flex;gap:10px;padding:8px 0;border-bottom:1px solid #f0ede8">
            <div style="width:8px;height:8px;border-radius:50%;background:${f.level === "high" ? "#8b2e2e" : "#c08a3e"};margin-top:5px;flex-shrink:0"></div>
            <span style="font-size:13px;color:#1a1814">${esc(f.text)}</span>
        </div>`).join("");

    const packHtml = b.pack.length === 0 ? empty("Nothing waiting to be packed.") : `
    <table ${TABLE}>
    <thead><tr style="background:#f2efe9"><th ${TH}>Customer</th><th ${TH}>What</th><th ${TH}>Waiting</th></tr></thead>
    <tbody>${b.pack.map(p => `<tr>
        <td ${TD}>${esc(p.name)}${p.b2b ? " " + tag("B2B", "#ece8df", "#6b6660") : ""}${p.gift ? " " + tag("Gift", "#f3e6ea", "#8b3a52") : ""}${p.cod ? " " + tag("COD", "#ece8df", "#6b6660") : ""}${p.owed ? "<br>" + tag(formatCurrency(p.owed) + " not paid", "#fbeaea", "#8b2e2e") : ""}</td>
        <td ${TDM}>${esc(p.items)}</td>
        <td ${TD}>${p.late ? `<strong style="color:#8b2e2e">${p.waiting}</strong>` : p.waiting}</td>
    </tr>`).join("")}</tbody></table>`;

    const owedHtml = (b.owed.list.length === 0 && !b.owed.cod.count) ? empty("Nobody owes you money right now.") : `
    ${b.owed.list.length ? `<table ${TABLE}>
    <thead><tr style="background:#f2efe9"><th ${TH}>Who</th><th ${TH}>Owed</th><th ${TH}>Order</th></tr></thead>
    <tbody>${b.owed.list.map(r => `<tr>
        <td ${TD}>${esc(r.name)}</td>
        <td ${TD}><strong>${formatCurrency(r.owed)}</strong>${r.owed !== r.total ? `<br><span style="font-size:11px;color:#6b6660">of ${formatCurrency(r.total)}</span>` : ""}</td>
        <td ${TDM}>${r.where}<br>ordered ${r.since} ago</td>
    </tr>`).join("")}</tbody></table>` : ""}
    ${b.owed.cod.count ? `<p style="margin:10px 0 0;font-size:12px;color:#6b6660">Plus ${formatCurrency(b.owed.cod.amount)} cash on delivery still to collect on ${b.owed.cod.count} order${b.owed.cod.count > 1 ? "s" : ""}.</p>` : ""}`;

    const stockHtml = (b.stock.items.length === 0 && b.stock.kitsOut.length === 0) ? empty(`Nothing at ${5} or fewer.`) : `
    ${b.stock.items.map(s => `
        <div style="display:flex;justify-content:space-between;padding:7px 0;border-bottom:1px solid #f0ede8">
            <span style="font-size:13px;color:#1a1814">${esc(s.name)} · ${esc(s.color)}</span>
            <span style="font-size:13px;font-weight:500;color:${s.left === 0 ? "#8b2e2e" : "#8b5a2b"}">${s.left === 0 ? "Sold out" : s.left + " left"}${s.held ? ` <span style="font-weight:400;color:#a09890">(+${s.held} held back)</span>` : ""}</span>
        </div>`).join("")}
    ${b.stock.kitsOut.length ? `<p style="margin:10px 0 0;font-size:12px;color:#6b6660">Kits not available: ${esc(b.stock.kitsOut.map(k => `${k.kit} (${k.color})`).join(", "))}</p>` : ""}`;

    const cartsHtml = b.carts.length === 0 ? empty("No unpaid carts in the last 3 days.") : b.carts.map(c => `
        <div style="display:flex;justify-content:space-between;gap:10px;padding:8px 0;border-bottom:1px solid #f0ede8">
            <span style="font-size:13px;color:#1a1814">${esc(c.name)} · ${formatCurrency(c.total)} <span style="color:#a09890">· ${c.ago} ago${c.reminded ? " · reminder sent" : ""}</span></span>
            ${c.link ? `<a href="${esc(c.link)}" style="font-size:12px;color:#1a1814;font-weight:500;white-space:nowrap">Open cart →</a>` : ""}
        </div>`).join("");

    const urgentHtml = urgentCompliance.length === 0 ? empty("No urgent compliance tasks.") : urgentCompliance.map(t => `
        <div style="display:flex;gap:10px;padding:8px 0;border-bottom:1px solid #f0ede8">
            <div style="width:8px;height:8px;border-radius:50%;background:#8b2e2e;margin-top:5px;flex-shrink:0"></div>
            <span style="font-size:13px;color:#1a1814">${esc(t.name)}</span>
        </div>`).join("");

    const deadlinesHtml = upcomingDeadlines.length === 0 ? "" : `
    <div style="margin-top:20px">
        ${upcomingDeadlines.map(t => `<div style="display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid #f0ede8">
                <span style="font-size:13px;color:#1a1814">${esc(t.name)}</span>
                <span style="font-size:12px;color:#8b5a2b;font-weight:500">${esc(t.deadline)}</span>
            </div>`).join("")}
    </div>`;

    const focus = b.flags[0]?.text || urgentCompliance[0]?.name || (b.pack[0] ? `Ship ${b.pack[0].name}'s order` : "Post a Founder Files update on your personal account");

    return `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f5f2ed;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f5f2ed;padding:32px 16px">
<tr><td align="center">
<table width="560" cellpadding="0" cellspacing="0" style="background:#faf9f6;border-radius:12px;overflow:hidden;max-width:100%">

<!-- HEADER -->
<tr><td style="background:#1a1814;padding:28px 32px">
    <p style="margin:0;font-size:10px;letter-spacing:0.15em;color:#c8b8a2;text-transform:uppercase;margin-bottom:6px">The Ritual Co · Daily Briefing</p>
    <h1 style="margin:0;font-size:22px;color:#faf9f6;font-weight:400">${todayStr}</h1>
    <p style="margin:8px 0 0;font-size:13px;color:#a09890">Good morning, Gitika. ${b.flags.length ? `${b.flags.length} thing${b.flags.length > 1 ? "s" : ""} need${b.flags.length > 1 ? "" : "s"} a look today.` : "Nothing is stuck today."}</p>
</td></tr>

<!-- STATS -->
<tr><td style="padding:20px 32px 0">
    <table width="100%" cellpadding="0" cellspacing="0"><tr>
        ${stat("Yesterday", formatCurrency(y.revenue), `${y.orders} order${y.orders === 1 ? "" : "s"}${y.web ? ` · avg ${formatCurrency(y.aov)} online` : ""}`)}
        <td style="width:2%"></td>
        ${stat("To pack", b.pack.length, b.pack.filter(p => p.late).length ? `${b.pack.filter(p => p.late).length} waiting 2+ days` : "")}
        <td style="width:2%"></td>
        ${stat("Owed to you", formatCurrency(b.owed.total), b.owed.people ? `${b.owed.people} customer${b.owed.people > 1 ? "s" : ""}${b.owed.cod.count ? " + COD" : ""}` : (b.owed.cod.count ? "COD to collect" : ""))}
    </tr></table>
</td></tr>

${section("Needs attention", flagsHtml)}
${section("To pack", packHtml + `<p style="margin:10px 0 0;font-size:12px"><a href="https://theritualco.in/admin/orders.html" style="color:#1a1814;font-weight:500">Open orders dashboard →</a></p>`)}
${section("Money owed", owedHtml)}
${section("Low stock", stockHtml)}
${section("Unpaid carts", cartsHtml)}
${section("Compliance", urgentHtml + deadlinesHtml + `<p style="margin:10px 0 0;font-size:12px"><a href="https://theritualco.in/admin/compliance.html" style="color:#1a1814;font-weight:500">Open compliance tracker →</a></p>`)}

<!-- TODAY'S FOCUS -->
<tr><td style="padding:28px 32px 0">
    <h2 ${H2}>Pick one thing</h2>
    <div style="background:#f2efe9;border-radius:8px;padding:16px">
        <p style="margin:0;font-size:14px;color:#1a1814;font-weight:500">${esc(focus)}</p>
        <p style="margin:6px 0 0;font-size:12px;color:#6b6660">If you do only one thing today, make it this.</p>
    </div>
</td></tr>

<!-- FOOTER -->
<tr><td style="padding:28px 32px;border-top:1px solid #ece8df">
    <p style="margin:0;font-size:11px;color:#a09890;text-align:center">The Ritual Co · Sent via morning briefing agent</p>
    <p style="margin:6px 0 0;font-size:11px;color:#a09890;text-align:center">This email is sent automatically every morning at 7 AM IST.</p>
</td></tr>

</table>
</td></tr>
</table>
</body>
</html>`;
}


// ── HANDLER ───────────────────────────────────────────────────────────────────
exports.handler = async (event) => {
    // Allow GET (from cron-job.org) or POST
    if (!["GET", "POST"].includes(event.httpMethod)) {
        return { statusCode: 405, body: "Method not allowed" };
    }

    // Optional secret key to prevent unauthorised triggers
    // Set BRIEFING_SECRET in Netlify env vars, pass as ?secret=xxx from cron-job.org
    const secret = process.env.BRIEFING_SECRET;
    if (secret) {
        const provided = event.queryStringParameters?.secret;
        if (provided !== secret) {
            return { statusCode: 401, body: "Unauthorised" };
        }
    }

    try {
        const [orders, inventory, sessions, complianceTasks] = await Promise.all([
            getOrders(),
            getInventory(),
            getCarts(),
            getComplianceTasks(),
        ]);
        const briefing = buildBriefing({ orders, inventory, sessions });
        const todayStr = new Date().toLocaleDateString("en-IN", {
            weekday: "long", day: "numeric", month: "long", year: "numeric",
            timeZone: "Asia/Kolkata",
        });

        const html = buildEmail(briefing, complianceTasks, todayStr);

        // Send via Resend
        const emailPayload = JSON.stringify({
            from: `${FROM_NAME} <${FROM_EMAIL}>`,
            to: TO_EMAILS,
            subject: `☀️ Ritual Co briefing — ${new Date().toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" })}`,
            html,
        });

        const resendRes = await request({
            hostname: "api.resend.com",
            path: "/emails",
            method: "POST",
            headers: {
                Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(emailPayload),
            },
        }, emailPayload);

        if (resendRes.status !== 200 && resendRes.status !== 201) {
            console.error("Resend error:", resendRes.body);
            return { statusCode: 500, body: "Email send failed" };
        }

        console.log("Morning briefing sent successfully");
        return { statusCode: 200, body: JSON.stringify({ ok: true, flags: briefing.flags.length, to_pack: briefing.pack.length }) };
    } catch (err) {
        console.error("Briefing agent error:", err);
        return { statusCode: 500, body: err.message };
    }
};
module.exports.buildEmail = buildEmail;
