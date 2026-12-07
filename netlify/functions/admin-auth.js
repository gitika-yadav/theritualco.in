// netlify/functions/admin-auth.js
// Validates an admin password and returns a short-lived session token.
// ADMIN_PASSWORD → owner (everything). STAFF_PASSWORD (optional) → staff: orders,
// shipping and events, without revenue figures or owner-only reports.

const { signAdminPayload } = require("./shared/verify-admin-token");

exports.handler = async (event) => {
    if (event.httpMethod !== "POST") return { statusCode: 405, body: "Method Not Allowed" };

    const { password } = JSON.parse(event.body || "{}");

    let role = null;
    if (password && password === process.env.ADMIN_PASSWORD) role = "owner";
    else if (password && process.env.STAFF_PASSWORD && password === process.env.STAFF_PASSWORD && process.env.STAFF_PASSWORD !== process.env.ADMIN_PASSWORD) role = "staff";

    if (!role) {
        // Add a small delay to slow down brute force
        await new Promise(r => setTimeout(r, 500));
        return { statusCode: 401, body: JSON.stringify({ error: "Incorrect password" }) };
    }

    // Valid for 8 hours
    const expires = String(Date.now() + 8 * 60 * 60 * 1000);
    const token = role === "owner"
        ? `${expires}.${signAdminPayload(expires)}`
        : `${expires}.staff.${signAdminPayload(`${expires}.staff`)}`;

    return {
        statusCode: 200,
        body: JSON.stringify({ token, role }),
    };
};
