// netlify/functions/admin-inventory.js
// Data for /admin/inventory: stock, units out and days of cover per SKU
// (product × colour). One call per page load. Money fields are owner only.

const { createClient } = require("@supabase/supabase-js");
const { adminRole, hasArea, getTokenFromEvent } = require("./shared/verify-admin-token");
const { inventoryInsights } = require("./shared/inventory-insights");
const { INCOMING } = require("./shared/incoming-stock");

const json = (statusCode, body) => ({ statusCode, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify(body) });

// Staff see units only: no retail value, cost, stock value or unit prices.
const MONEY_KEYS = new Set(["retail_value", "incoming_retail_value", "incoming_value", "stock_value", "value", "unit_cost", "unit_price"]);
function stripMoney(x) {
    if (Array.isArray(x)) return x.map(stripMoney);
    if (x && typeof x === "object") {
        const o = {};
        for (const [k, v] of Object.entries(x)) if (!MONEY_KEYS.has(k)) o[k] = stripMoney(v);
        return o;
    }
    return x;
}

exports.handler = async (event) => {
    const role = adminRole(getTokenFromEvent(event));
    if (!role || !hasArea(getTokenFromEvent(event), "inventory")) return json(401, { error: "Unauthorized" });

    const q = event.queryStringParameters || {};
    const velocityDays = [7, 14, 30, 60].includes(Number(q.velocity)) ? Number(q.velocity) : 30;
    const days = 90;
    const since = new Date(Date.now() - (days + 1) * 864e5).toISOString();

    const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
    try {
        const [inv, ord, costs] = await Promise.all([
            sb.from("inventory").select("product_id, color, sku, stock, damaged, active, price_paise"),
            sb.from("orders").select("created_at, status, channel, payment_method, items").gte("created_at", since),
            role === "owner" ? sb.from("product_costs").select("product_id, landed_cost_paise") : Promise.resolve({ data: [] }),
        ]);
        if (inv.error) throw inv.error;
        if (ord.error) throw ord.error;
        const out = inventoryInsights(inv.data, ord.data, costs.data || [], { days, velocityDays, incoming: INCOMING });
        out.role = role;
        return json(200, role === "owner" ? out : stripMoney(out));
    } catch (err) {
        console.error("admin-inventory:", err);
        return json(500, { error: err.message });
    }
};

module.exports._test = { stripMoney };
