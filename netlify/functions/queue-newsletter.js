// netlify/functions/queue-newsletter.js
// Send button on /admin/newsletter.
//   POST { subject, preheader, headline, body, cta_text, cta_url,
//          show_dumbbells, show_yogabelt, show_bundle, custom_emails: ["Name <email>" | "email"] }
// - custom_emails given → sends only to those (owner or staff; use it for tests)
// - no custom_emails     → sends to everyone on the Waitlist sheet (owner login only)
// Sends through Resend's batch API (100 per call) so a full list finishes in seconds.

const { google } = require("googleapis");
const { adminRole, hasArea, getTokenFromEvent } = require("./shared/verify-admin-token");
const { logActivity } = require("./shared/admin-users");

const json = (statusCode, body) => ({ statusCode, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify(body) });
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

function parseRecipients(lines) {
    const seen = new Set(), out = [];
    for (const raw of lines || []) {
        const entry = String(raw || "").trim();
        if (!entry) continue;
        const m = entry.match(/^(.+?)\s*<(.+?)>$/);
        const name = m ? m[1].trim() : "";
        const email = (m ? m[2] : entry).trim().toLowerCase();
        if (!EMAIL_RE.test(email) || seen.has(email)) continue;
        seen.add(email);
        out.push({ name, email });
    }
    return out;
}

// Current catalogue blocks (prices as on theritualco.in, no launch-era offers).
const BLOCKS = {
    dumbbells: `
  <div style="padding:28px 32px;border-bottom:1px solid #e8e2dc;">
    <p style="font-size:10px;letter-spacing:.14em;text-transform:uppercase;color:#a09890;margin:0 0 10px;">Signature product</p>
    <h2 style="font-size:22px;font-weight:400;margin:0 0 8px;color:#1a1714;">Capsule Dumbbells</h2>
    <p style="font-size:15px;color:#7a6f68;line-height:1.7;margin:0 0 14px;">Soft-touch silicone, an easy ~35 mm grip, and colours you'll want to leave out: Vanilla Cream, Strawberry Milk, Oat Latte and Onyx Black.</p>
    <p style="font-size:14px;color:#3a3330;margin:0 0 18px;">1 kg pair ₹2,499 &nbsp;·&nbsp; 2 kg pair ₹2,999</p>
    <a href="https://theritualco.in/products/capsule-dumbbell" style="display:inline-block;background:#1a1714;color:#f5f2ee;text-decoration:none;padding:11px 22px;border-radius:6px;font-size:13px;">Shop Capsule Dumbbells</a>
  </div>`,
    yogabelt: `
  <div style="padding:28px 32px;border-bottom:1px solid #e8e2dc;">
    <p style="font-size:10px;letter-spacing:.14em;text-transform:uppercase;color:#a09890;margin:0 0 10px;">For your stretch</p>
    <h2 style="font-size:22px;font-weight:400;margin:0 0 8px;color:#1a1714;">The Ritual Belt</h2>
    <p style="font-size:15px;color:#7a6f68;line-height:1.7;margin:0 0 14px;">Organic cotton, 96 inches long with an adjustable metal buckle. In Vanilla Cream, Onyx Black and Oat Latte.</p>
    <p style="font-size:14px;color:#3a3330;margin:0 0 18px;">₹499</p>
    <a href="https://theritualco.in/products/the-ritual-belt" style="display:inline-block;background:#1a1714;color:#f5f2ee;text-decoration:none;padding:11px 22px;border-radius:6px;font-size:13px;">Shop The Ritual Belt</a>
  </div>`,
    bundle: `
  <div style="padding:22px 32px;background:#f9f6f2;border-bottom:1px solid #e8e2dc;">
    <p style="font-size:15px;color:#3a3330;margin:0 0 6px;">Free shipping on every order across India.</p>
    <p style="font-size:14px;color:#7a6f68;margin:0;">Cash on delivery available. Kits save more than buying pieces separately: <a href="https://theritualco.in/products/bundles" style="color:#7a6a5e;">see the kits</a>.</p>
  </div>`,
};

function buildEmail(p, firstName) {
    const paras = String(p.body || "").split(/\n{2,}/).map((x) => `<p style="font-size:16px;color:#7a6f68;line-height:1.8;margin:0 0 14px;">${esc(x).replace(/\n/g, "<br/>")}</p>`).join("");
    const cta = p.cta_text && /^https:\/\//.test(p.cta_url || "") ? `<p style="margin:22px 0 0;"><a href="${esc(p.cta_url)}" style="display:inline-block;background:#1a1714;color:#f5f2ee;text-decoration:none;padding:12px 24px;border-radius:6px;font-size:14px;">${esc(p.cta_text)}</a></p>` : "";
    return `<!doctype html><html><body style="margin:0;background:#f5f2ee;">
<span style="display:none;max-height:0;overflow:hidden;">${esc(p.preheader || "")}</span>
<div style="font-family:Georgia,serif;max-width:580px;margin:0 auto;color:#3a3330;background:#fff;">
  <div style="padding:28px 32px 0;"><p style="font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:#a09890;margin:0 0 20px;">The Ritual Co.</p></div>
  <div style="padding:8px 32px 30px;border-bottom:1px solid #e8e2dc;">
    <h1 style="font-size:30px;font-weight:400;line-height:1.25;margin:0 0 18px;color:#1a1714;">${esc(p.headline)}, ${esc(firstName)}.</h1>
    ${paras}${cta}
  </div>
  ${p.show_dumbbells ? BLOCKS.dumbbells : ""}${p.show_yogabelt ? BLOCKS.yogabelt : ""}${p.show_bundle ? BLOCKS.bundle : ""}
  <div style="padding:26px 32px;"><p style="font-size:15px;color:#7a6f68;margin:0;">— Gitika &amp; The Ritual Co. team</p></div>
  <div style="padding:18px 32px;background:#f5f2ee;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:11px;color:#a09890;line-height:1.6;">
    You're receiving this because you signed up at theritualco.in. The Ritual Co., Delhi, India.<br/>
    <a href="mailto:hello@theritualco.in?subject=Unsubscribe" style="color:#a09890;">Unsubscribe</a>
  </div>
</div></body></html>`;
}

async function loadWaitlist() {
    const credentials = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT || "{}");
    const auth = new google.auth.JWT(credentials.client_email, null, credentials.private_key, ["https://www.googleapis.com/auth/spreadsheets.readonly"]);
    const sheets = google.sheets({ version: "v4", auth });
    const res = await sheets.spreadsheets.values.get({ spreadsheetId: process.env.SHEET_ID, range: "Waitlist!A:B" });
    return parseRecipients((res.data.values || []).map(([name, email]) => (name ? `${name} <${email}>` : email)));
}

async function sendBatch(messages) {
    const res = await fetch("https://api.resend.com/emails/batch", {
        method: "POST",
        headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify(messages),
    });
    if (!res.ok) throw new Error(await res.text());
}

exports.handler = async (event) => {
    if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });
    // Accepts the admin session token in x-admin-token or the page's legacy x-newsletter-secret header.
    const token = getTokenFromEvent(event) || event.headers?.["x-newsletter-secret"] || event.headers?.["X-Newsletter-Secret"];
    const role = adminRole(token);
    if (!role || !hasArea(token, "marketing")) return json(401, { error: "Please sign in again" });

    let p;
    try { p = JSON.parse(event.body || "{}"); } catch { return json(400, { error: "Bad request" }); }
    const subject = String(p.subject || "").trim().slice(0, 200), headline = String(p.headline || "").trim().slice(0, 200);
    if (!subject || !headline || !String(p.body || "").trim()) return json(400, { error: "Fill in subject, headline and message" });

    const custom = parseRecipients(p.custom_emails);
    let recipients;
    if (custom.length) recipients = custom;
    else {
        if (role !== "owner") return json(403, { error: "Sending to all subscribers needs the owner login. Add test emails in Custom recipients instead." });
        try { recipients = await loadWaitlist(); } catch (e) { console.error("[NEWSLETTER_SHEET]", e.message); return json(500, { error: "Couldn't read the subscriber list" }); }
    }
    if (!recipients.length) return json(200, { sent: 0, failed: 0, failures: [] });
    if (!process.env.RESEND_API_KEY) return json(500, { error: "Email sending isn't configured" });

    let sent = 0, failed = 0;
    const failures = [];
    for (let i = 0; i < recipients.length; i += 100) {
        const chunk = recipients.slice(i, i + 100);
        const messages = chunk.map((r) => ({
            from: "The Ritual Co. <hello@theritualco.in>",
            reply_to: "hello@theritualco.in",
            to: [r.email], subject,
            html: buildEmail({ ...p, headline }, (r.name || "").split(" ")[0] || "there"),
            headers: { "List-Unsubscribe": "<mailto:hello@theritualco.in?subject=Unsubscribe>" },
        }));
        try { await sendBatch(messages); sent += chunk.length; }
        catch (e) { failed += chunk.length; failures.push(...chunk.map((r) => r.email)); console.error("[NEWSLETTER_BATCH]", e.message); }
    }
    console.info(`[NEWSLETTER] ${role} sent=${sent} failed=${failed} subject="${subject}"`);
    try {
        const { createClient } = require("@supabase/supabase-js");
        if (process.env.SUPABASE_URL) await logActivity(createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY), event, "newsletter", { subject, count: sent, all: !custom.length });
    } catch (e) { console.warn("activity log:", e.message); }
    return json(200, { sent, failed, failures });
};

module.exports._test = { parseRecipients, buildEmail };
