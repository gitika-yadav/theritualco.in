const { createClient } = require("@supabase/supabase-js");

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

    const { data, error } = await supabase.rpc("wallet_summary", { p_user_id: userData.user.id });
    if (error) {
        console.error("Wallet summary error:", error);
        return { statusCode: 500, body: JSON.stringify({ error: "Could not load your coins." }) };
    }

    const row = Array.isArray(data) ? (data[0] || {}) : (data || {});
    return {
        statusCode: 200,
        body: JSON.stringify({
            available_paise: Number(row.available_paise) || 0,
            total_paise: Number(row.total_paise) || 0,
            expiring_soon_paise: Number(row.expiring_soon_paise) || 0,
            expiring_soon_at: row.expiring_soon_at || null,
        }),
    };
};
