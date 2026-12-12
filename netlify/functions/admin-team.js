// netlify/functions/admin-team.js
// Backs /admin/team. Owner only.
//   GET                                          → { users, activity, roles }
//   POST {action:"add", name, role, email?}      → { user, invite_url, emailed }
//   POST {action:"invite", id}                   → new one-time link (also how you reset a forgotten password)
//   POST {action:"set_role", id, role}
//   POST {action:"deactivate", id} / {action:"activate", id}
// Nobody's password passes through here: each person sets it from their own invite link.
// Deactivating someone stops new sign-ins at once; a session they already have ends within 8 hours.

const { createClient } = require("@supabase/supabase-js");
const { verifyOwnerToken, getTokenFromEvent, TEAM_ROLES, ROLE_AREAS, ROLE_LABEL } = require("./shared/verify-admin-token");
const { newInvite } = require("./shared/admin-users");
const { esc } = require("./shared/team-email");

const SITE = process.env.URL || "https://theritualco.in";
const json = (statusCode, body) => ({ statusCode, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify(body) });
const clean = (v, max = 120) => { const s = String(v == null ? "" : v).trim(); return s ? s.slice(0, max) : null; };
const PUBLIC = "id, name, role, email, active, created_at, password_set_at, last_login_at, invite_expires_at";

const inviteUrl = (token) => `${SITE}/admin/setup?t=${encodeURIComponent(token)}`;

async function emailInvite(user, url) {
    if (!user.email || !process.env.RESEND_API_KEY) return false;
    const html = `<!doctype html><html><body style="margin:0;background:#f5f2ee;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#2b2420;">
<div style="max-width:560px;margin:0 auto;padding:28px 18px;">
  <div style="font-size:11px;letter-spacing:.18em;text-transform:uppercase;color:#9a8f86;margin-bottom:6px;">The Ritual Co. · Team</div>
  <h1 style="font-size:22px;font-weight:500;margin:0 0 10px;">Hi ${esc(user.name)}, set up your admin login</h1>
  <p style="font-size:14px;line-height:1.6;color:#6f655d;">You've been added to The Ritual Co. admin as <b>${esc(ROLE_LABEL[user.role])}</b>. Choose your own password here (the link works once, for 3 days):</p>
  <p style="margin:22px 0;"><a href="${url}" style="background:#2b2420;color:#f5f2ee;text-decoration:none;padding:12px 20px;border-radius:8px;font-size:14px;">Set my password</a></p>
  <p style="font-size:13px;line-height:1.6;color:#6f655d;">Then sign in at <a href="${SITE}/admin/" style="color:#7a6a5e;">theritualco.in/admin</a> with that password. Keep it to yourself; it's how the team log knows it was you.</p>
</div></body></html>`;
    const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from: "The Ritual Co. <hello@theritualco.in>", to: [user.email], subject: "Your Ritual Co. admin login", html }),
    });
    if (!res.ok) { console.warn("invite email failed:", await res.text()); return false; }
    return true;
}

exports.handler = async (event) => {
    if (!verifyOwnerToken(getTokenFromEvent(event))) return json(401, { error: "Unauthorized" });
    const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

    try {
        if (event.httpMethod === "GET") {
            const [{ data: users, error: e1 }, { data: activity, error: e2 }] = await Promise.all([
                sb.from("admin_users").select(PUBLIC).order("created_at"),
                sb.from("admin_activity").select("at, user_name, role, action, detail").order("at", { ascending: false }).limit(100),
            ]);
            if (e1) throw e1; if (e2) throw e2;
            return json(200, { users, activity, roles: TEAM_ROLES.map(r => ({ id: r, label: ROLE_LABEL[r], areas: ROLE_AREAS[r] })) });
        }
        if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });
        const b = JSON.parse(event.body || "{}");

        if (b.action === "add") {
            const name = clean(b.name, 60), role = String(b.role || ""), email = clean(b.email, 160);
            if (!name) return json(400, { error: "Add a name." });
            if (!TEAM_ROLES.includes(role)) return json(400, { error: "Pick a role." });
            if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json(400, { error: "That email doesn't look right." });
            const inv = newInvite();
            const { data: user, error } = await sb.from("admin_users")
                .insert({ name, role, email: email ? email.toLowerCase() : null, invite_hash: inv.hash, invite_expires_at: inv.expires_at })
                .select(PUBLIC).single();
            if (error) throw error;
            const url = inviteUrl(inv.token);
            return json(200, { user, invite_url: url, emailed: await emailInvite(user, url) });
        }

        const id = String(b.id || "");
        if (!/^[0-9a-f-]{36}$/.test(id)) return json(400, { error: "Missing person." });

        if (b.action === "invite") {
            const inv = newInvite();
            const { data: user, error } = await sb.from("admin_users")
                .update({ invite_hash: inv.hash, invite_expires_at: inv.expires_at }).eq("id", id).select(PUBLIC).single();
            if (error) throw error;
            const url = inviteUrl(inv.token);
            return json(200, { user, invite_url: url, emailed: await emailInvite(user, url) });
        }
        if (b.action === "set_role") {
            if (!TEAM_ROLES.includes(b.role)) return json(400, { error: "Pick a role." });
            const { data: user, error } = await sb.from("admin_users").update({ role: b.role }).eq("id", id).select(PUBLIC).single();
            if (error) throw error;
            return json(200, { user });
        }
        if (b.action === "deactivate" || b.action === "activate") {
            const patch = b.action === "activate" ? { active: true } : { active: false, invite_hash: null, invite_expires_at: null };
            const { data: user, error } = await sb.from("admin_users").update(patch).eq("id", id).select(PUBLIC).single();
            if (error) throw error;
            return json(200, { user });
        }
        return json(400, { error: "Unknown action" });
    } catch (e) {
        console.error("admin-team:", e);
        return json(500, { error: e.message || "Something went wrong" });
    }
};
