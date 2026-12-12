// netlify/functions/shared/admin-users.js
// Team logins: each person has their own password (stored only as a scrypt hash) and a role.
// The owner adds people on /admin/team; each person sets their own password from a one-time
// invite link (/admin/setup), so nobody else ever sees it.

const crypto = require("crypto");
const { adminUser, getTokenFromEvent } = require("./verify-admin-token");

const SCRYPT = { N: 16384, r: 8, p: 1 };
const MIN_PASSWORD = 10;

function hashPassword(password) {
    const salt = crypto.randomBytes(16);
    const key = crypto.scryptSync(String(password), salt, 32, SCRYPT);
    return `scrypt$${salt.toString("hex")}$${key.toString("hex")}`;
}

function checkPassword(password, stored) {
    if (!stored || !password) return false;
    const [kind, saltHex, keyHex] = String(stored).split("$");
    if (kind !== "scrypt" || !saltHex || !keyHex) return false;
    const key = crypto.scryptSync(String(password), Buffer.from(saltHex, "hex"), 32, SCRYPT);
    const want = Buffer.from(keyHex, "hex");
    return want.length === key.length && crypto.timingSafeEqual(key, want);
}

// Invite links carry a random token; only its sha256 is stored.
function newInvite() {
    const token = crypto.randomBytes(24).toString("base64url");
    return { token, hash: sha256(token), expires_at: new Date(Date.now() + 72 * 3600 * 1000).toISOString() };
}
const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");

// The active team member whose password this is, or null.
async function findUserByPassword(sb, password) {
    if (!password) return null;
    const { data, error } = await sb.from("admin_users").select("id, name, role, password_hash").eq("active", true).not("password_hash", "is", null);
    if (error) throw error;
    for (const u of data || []) if (checkPassword(password, u.password_hash)) return u;
    return null;
}

// Why a new password can't be used, or null if it's fine. Passwords must be unique across
// the team because sign-in is by password alone (the existing lock screens have no name field).
async function passwordProblem(sb, password, selfId) {
    const p = String(password || "");
    if (p.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
    if (p === process.env.ADMIN_PASSWORD || (process.env.STAFF_PASSWORD && p === process.env.STAFF_PASSWORD)) return "Choose a different password.";
    const other = await findUserByPassword(sb, p);
    if (other && other.id !== selfId) return "Choose a different password.";
    return null;
}

// Record who did what (shown to the owner on /admin/team). Never blocks or fails the request.
async function logActivity(sb, event, action, detail) {
    try {
        const u = adminUser(getTokenFromEvent(event));
        if (!u) return;
        await sb.from("admin_activity").insert({ user_id: u.userId, user_name: u.name, role: u.role, action: String(action).slice(0, 80), detail: detail || null });
    } catch (e) {
        console.warn("activity log failed:", e.message);
    }
}

module.exports = { hashPassword, checkPassword, newInvite, sha256, findUserByPassword, passwordProblem, logActivity, MIN_PASSWORD };
