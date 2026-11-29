const { createClient } = require("@supabase/supabase-js");
const { walletSummary } = require("./shared/wallet");

const supabase = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_KEY
);

function getToken(event) {
    const header = (event.headers && (event.headers.authorization || event.headers.Authorization)) || "";
    const match = /^Bearer\s+(.+)$/i.exec(String(header).trim());
    return match ? match[1] : null;
}

exports.handler = async (event) => {
    if (event.httpMethod !== "GET") {
        return { statusCode: 405, body: "Method Not Allowed" };
    }

    const token = getToken(event);
    if (!token) {
        return { statusCode: 401, body: JSON.stringify({ error: "Sign in to view your coins." }) };
    }

    const { data: userData, error: userErr } = await supabase.auth.getUser(token);
    if (userErr || !userData || !userData.user) {
        return { statusCode: 401, body: JSON.stringify({ error: "Your session has expired. Please sign in again." }) };
    }

    try {
        const summary = await walletSummary(supabase, userData.user.id);
        return {
            statusCode: 200,
            headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
            body: JSON.stringify(summary),
        };
    } catch (error) {
        console.error("Wallet summary error:", error);
        return { statusCode: 500, body: JSON.stringify({ error: "Could not load your coins." }) };
    }
};
