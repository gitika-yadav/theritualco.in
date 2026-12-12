// netlify/functions/team-setup.js
// Public endpoint behind /admin/setup: a team member opens their one-time invite link and
// chooses their own password.
//   GET  ?t=<invite token>              → { name, role_label } if the link is valid
//   POST {t, password}                  → { ok: true }; the link stops working

const { createClient } = require("@supabase/supabase-js");
const { ROLE_LABEL } = require("./shared/verify-admin-token");
const { sha256, hashPassword, passwordProblem } = require("./shared/admin-users");

const json = (statusCode, body) => ({ statusCode, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify(body) });
const BAD_LINK = "This link has expired or was already used. Ask for a new one.";

async function userForInvite(sb, token) {
    if (!token || String(token).length > 100) return null;
    const { data, error } = await sb.from("admin_users").select("id, name, role, active, invite_expires_at")
        .eq("invite_hash", sha256(token)).maybeSingle();
    if (error) throw error;
    if (!data || !data.active || !data.invite_expires_at || new Date(data.invite_expires_at) < new Date()) return null;
    return data;
}

exports.handler = async (event) => {
    const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
    try {
        if (event.httpMethod === "GET") {
            const u = await userForInvite(sb, event.queryStringParameters?.t);
            if (!u) return json(404, { error: BAD_LINK });
            return json(200, { name: u.name, role_label: ROLE_LABEL[u.role] });
        }
        if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });
        const b = JSON.parse(event.body || "{}");
        const u = await userForInvite(sb, b.t);
        if (!u) { await new Promise(r => setTimeout(r, 400)); return json(404, { error: BAD_LINK }); }
        const problem = await passwordProblem(sb, b.password, u.id);
        if (problem) return json(400, { error: problem });
        const { error } = await sb.from("admin_users").update({
            password_hash: hashPassword(b.password), password_set_at: new Date().toISOString(),
            invite_hash: null, invite_expires_at: null,
        }).eq("id", u.id);
        if (error) throw error;
        return json(200, { ok: true, name: u.name });
    } catch (e) {
        console.error("team-setup:", e);
        return json(500, { error: "Something went wrong. Try again." });
    }
};
