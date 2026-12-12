// netlify/functions/shared/team-email.js
// Operational emails for the team (events, stock going out, deliverables).
// To: marketing@theritualco.in (MARKETING_EMAIL), CC: the owner's Gmail (TEAM_EMAIL_CC,
// set it to "" in Netlify to stop the copy). Orders, payments and finance never go here.

const MARKETING_EMAIL = process.env.MARKETING_EMAIL || "marketing@theritualco.in";
const OWNER_CC = process.env.TEAM_EMAIL_CC !== undefined ? process.env.TEAM_EMAIL_CC : "theritualcoofficial@gmail.com";

const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const COLOUR = { Black: "Onyx Black", Cream: "Vanilla Cream", Pink: "Strawberry Milk", Coffee: "Oat Latte" };
const colourName = (c) => COLOUR[c] || c || "";

// "Sat 12 Dec, 8:30 am" in IST
function fmtWhen(iso) {
    if (!iso) return "date not set";
    return new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}
function fmtDay(ymd) {
    if (!ymd) return "—";
    return new Date(String(ymd).slice(0, 10) + "T12:00:00+05:30").toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
}
function istToday() { return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }); }
function istAddDays(ymd, n) {
    const d = new Date(ymd + "T12:00:00+05:30"); d.setDate(d.getDate() + n);
    return d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}
function istDayOf(iso) { return iso ? new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }) : null; }

// Simple branded wrapper. `blocks` is HTML.
function teamEmailHtml(title, intro, blocks) {
    return `<!doctype html><html><body style="margin:0;background:#f5f2ee;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#2b2420;">
<div style="max-width:620px;margin:0 auto;padding:28px 18px;">
  <div style="font-size:11px;letter-spacing:.18em;text-transform:uppercase;color:#9a8f86;margin-bottom:6px;">The Ritual Co. · Events &amp; ops</div>
  <h1 style="font-size:22px;font-weight:500;margin:0 0 8px;">${esc(title)}</h1>
  ${intro ? `<p style="font-size:14px;line-height:1.6;color:#6f655d;margin:0 0 18px;">${intro}</p>` : ""}
  ${blocks}
  <p style="font-size:12px;color:#a09890;margin-top:26px;">Manage events and checklists at <a href="https://theritualco.in/admin/event-plans" style="color:#7a6a5e;">theritualco.in/admin/event-plans</a> · stock at <a href="https://theritualco.in/admin/event-order" style="color:#7a6a5e;">/admin/event-order</a></p>
</div></body></html>`;
}
function section(title, inner) {
    return `<div style="background:#fff;border:1px solid #ebe5de;border-radius:12px;padding:16px 18px;margin-bottom:14px;">
  <div style="font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#9a8f86;margin-bottom:10px;">${esc(title)}</div>${inner}</div>`;
}
function table(rows) {
    if (!rows.length) return `<p style="font-size:14px;color:#9a8f86;margin:0;">Nothing here.</p>`;
    return `<table style="width:100%;border-collapse:collapse;font-size:14px;">${rows.map((r) =>
        `<tr>${r.map((c, i) => `<td style="padding:6px 0;border-top:1px solid #f1ece6;${i === r.length - 1 && r.length > 1 ? "text-align:right;color:#6f655d;" : ""}">${c}</td>`).join("")}</tr>`).join("")}</table>`;
}

async function sendTeamEmail(subject, html, { dry } = {}) {
    if (dry) return { dry: true, to: MARKETING_EMAIL, cc: OWNER_CC, subject };
    if (!process.env.RESEND_API_KEY) return { skipped: "no RESEND_API_KEY" };
    const body = {
        from: "The Ritual Co. <hello@theritualco.in>",
        reply_to: MARKETING_EMAIL,
        to: [MARKETING_EMAIL],
        subject, html,
    };
    if (OWNER_CC) body.cc = [OWNER_CC];
    const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error("Resend: " + (await res.text()));
    return { sent: true };
}

module.exports = {
    MARKETING_EMAIL, OWNER_CC, esc, colourName, fmtWhen, fmtDay, istToday, istAddDays, istDayOf,
    teamEmailHtml, section, table, sendTeamEmail,
};
