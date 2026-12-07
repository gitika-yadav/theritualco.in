// netlify/functions/shared/verify-admin-token.js
// Verifies the session token issued by admin-auth.js.
// Owner token: "<expiresMs>.<hmacHex>"        hmac = HMAC-SHA256(ADMIN_PASSWORD, expiresMs)
// Staff token: "<expiresMs>.staff.<hmacHex>"  hmac = HMAC-SHA256(ADMIN_PASSWORD, "<expiresMs>.staff")
// Staff (STAFF_PASSWORD) can create, ship and manage orders and events, but not see revenue reports.

const crypto = require("crypto");

function sign(payload) {
    return crypto.createHmac("sha256", process.env.ADMIN_PASSWORD).update(payload).digest("hex");
}

// "owner", "staff", or null if the token is missing, expired or forged.
function adminRole(token) {
    if (!token || !process.env.ADMIN_PASSWORD) return null;
    const parts = String(token).split(".");
    let expiresStr, role, payload, sig;
    if (parts.length === 2) { [expiresStr, sig] = parts; role = "owner"; payload = expiresStr; }
    else if (parts.length === 3 && parts[1] === "staff") { [expiresStr, , sig] = parts; role = "staff"; payload = `${expiresStr}.staff`; }
    else return null;
    const expires = parseInt(expiresStr, 10);
    if (!expires || Date.now() > expires) return null;
    try {
        return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(sign(payload))) ? role : null;
    } catch {
        return null; // length mismatch etc.
    }
}

// Any signed-in admin: owner or staff.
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

module.exports = { verifyAdminToken, verifyOwnerToken, adminRole, getTokenFromEvent, signAdminPayload: sign };
