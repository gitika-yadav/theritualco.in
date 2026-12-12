// netlify/functions/shared/verify-admin-token.js
// Verifies the session token issued by admin-auth.js.
// Owner token:  "<expiresMs>.<hmacHex>"                         hmac over "<expiresMs>"
// Staff token:  "<expiresMs>.staff.<hmacHex>"                   hmac over "<expiresMs>.staff"   (shared STAFF_PASSWORD, legacy)
// Team token:   "<expiresMs>.<role>.<userId>.<nameB64>.<hmacHex>" hmac over everything before the last dot
//               role is "marketing" or "ops"; each person has their own password (admin_users table).
// All tokens are signed with ADMIN_PASSWORD.

const crypto = require("crypto");

function sign(payload) {
    return crypto.createHmac("sha256", process.env.ADMIN_PASSWORD).update(payload).digest("hex");
}

// What each role can reach. Owner: everything.
//   orders    → orders list, status updates, shipping, payment check, wholesale/creator orders
//   inventory → inventory, stock log, event stock out/back
//   events    → events, bookings, event plans
//   marketing → newsletter, outreach
const TEAM_ROLES = ["marketing", "ops"];
const ROLE_AREAS = {
    staff: ["orders", "inventory", "events", "marketing"],
    ops: ["orders", "inventory", "events"],
    marketing: ["events", "marketing"],
};
const ROLE_LABEL = { owner: "Owner", staff: "Staff (shared password)", ops: "Fulfilment / Ops", marketing: "Marketing" };

const b64 = (s) => Buffer.from(String(s), "utf8").toString("base64url");
const unb64 = (s) => { try { return Buffer.from(String(s), "base64url").toString("utf8"); } catch { return ""; } };

function teamToken(expires, role, userId, name) {
    const payload = `${expires}.${role}.${userId}.${b64(String(name || "").slice(0, 60))}`;
    return `${payload}.${sign(payload)}`;
}

// { role, userId, name } or null if the token is missing, expired or forged.
function adminUser(token) {
    if (!token || !process.env.ADMIN_PASSWORD) return null;
    const parts = String(token).split(".");
    let user, payload, sig;
    if (parts.length === 2) { payload = parts[0]; sig = parts[1]; user = { role: "owner", userId: null, name: "Owner" }; }
    else if (parts.length === 3 && parts[1] === "staff") { payload = `${parts[0]}.staff`; sig = parts[2]; user = { role: "staff", userId: null, name: "Staff" }; }
    else if (parts.length === 5 && TEAM_ROLES.includes(parts[1]) && /^[0-9a-f-]{36}$/.test(parts[2])) {
        payload = parts.slice(0, 4).join("."); sig = parts[4];
        user = { role: parts[1], userId: parts[2], name: unb64(parts[3]) || ROLE_LABEL[parts[1]] };
    } else return null;
    const expires = parseInt(parts[0], 10);
    if (!expires || Date.now() > expires) return null;
    try {
        return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(sign(payload))) ? user : null;
    } catch {
        return null; // length mismatch etc.
    }
}

// "owner", "staff", "ops", "marketing", or null.
function adminRole(token) {
    const u = adminUser(token);
    return u ? u.role : null;
}

// Can this token use an area ("orders", "inventory", "events", "marketing")?
function hasArea(token, area) {
    const role = adminRole(token);
    if (!role) return false;
    if (role === "owner") return true;
    return (ROLE_AREAS[role] || []).includes(area);
}

// Any signed-in admin, whatever the role.
function verifyAdminToken(token) {
    return adminRole(token) !== null;
}

// Owner only: revenue, customers, company filings.
function verifyOwnerToken(token) {
    return adminRole(token) === "owner";
}

function getTokenFromEvent(event) {
    // orders.html / update-order.js / admin-get-orders.js use x-admin-token
    const xToken = event.headers?.["x-admin-token"] || event.headers?.["X-Admin-Token"];
    if (xToken) return xToken;

    // compliance.html uses Authorization: Bearer <token>
    const auth = event.headers?.authorization || event.headers?.Authorization || "";
    if (auth.startsWith("Bearer ")) return auth.slice(7);

    return null;
}

module.exports = {
    verifyAdminToken, verifyOwnerToken, adminRole, adminUser, hasArea, getTokenFromEvent,
    signAdminPayload: sign, teamToken, TEAM_ROLES, ROLE_AREAS, ROLE_LABEL,
};
