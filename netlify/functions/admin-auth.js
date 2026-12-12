// netlify/functions/admin-auth.js
// Validates an admin password and returns a short-lived session token.
// ADMIN_PASSWORD → owner (everything). STAFF_PASSWORD (optional, legacy shared login) → staff.
// Otherwise the password is checked against team members on /admin/team (admin_users):
// each person's own password gives a token for their role (marketing / ops) and name.

const { createClient } = require("@supabase/supabase-js");
const { signAdminPayload, teamToken } = require("./shared/verify-admin-token");
const { findUserByPassword } = require("./shared/admin-users");

const HOURS = 8;

exports.handler = async (event) => {
    if (event.httpMethod !== "POST") return { statusCode: 405, body: "Method Not Allowed" };

    let password;
    try { ({ password } = JSON.parse(event.body || "{}")); } catch { password = null; }
    const expires = String(Date.now() + HOURS * 60 * 60 * 1000);

    if (password && password === process.env.ADMIN_PASSWORD) {
        return ok({ token: `${expires}.${signAdminPayload(expires)}`, role: "owner", name: "Owner" });
    }
    if (password && process.env.STAFF_PASSWORD && password === process.env.STAFF_PASSWORD && process.env.STAFF_PASSWORD !== process.env.ADMIN_PASSWORD) {
        return ok({ token: `${expires}.staff.${signAdminPayload(`${expires}.staff`)}`, role: "staff", name: "Staff" });
    }

    if (password && String(password).length <= 200) {
        try {
            const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
            const u = await findUserByPassword(sb, password);
            if (u) {
                await sb.from("admin_users").update({ last_login_at: new Date().toISOString() }).eq("id", u.id);
                return ok({ token: teamToken(expires, u.role, u.id, u.name), role: u.role, name: u.name });
            }
        } catch (e) {
            console.warn("team login lookup failed:", e.message);
        }
    }

    // Small delay to slow down brute force
    await new Promise(r => setTimeout(r, 500));
    return { statusCode: 401, body: JSON.stringify({ error: "Incorrect password" }) };
};

const ok = (body) => ({ statusCode: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify(body) });
