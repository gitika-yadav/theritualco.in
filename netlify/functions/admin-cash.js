// netlify/functions/admin-cash.js
// /admin/cash: inputs for the cash runway. Owner only.
//   GET  → { settings, sales, owed, cod }
//   POST {settings}  → saves bank balance, fixed costs, ad spend, one-off payments
//
// "sales" is what a day of website + Amazon selling actually leaves in the bank over the
// last 30 days: what customers paid, less packaging, courier and payment fees. Stock is
// already paid for, and GST input credit from imports covers output GST for now, so
// neither is taken off (the page has a switch to take GST off anyway).

const { createClient } = require("@supabase/supabase-js");
const { adminRole, getTokenFromEvent } = require("./shared/verify-admin-token");
const { contributionMargins } = require("./shared/unit-economics");
const { loadOwed } = require("./shared/receivables");

const json = (statusCode, body) => ({ statusCode, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify(body) });
const SALE = ["paid", "cod_unpaid", "shipped", "delivered"];
const NOT_SALES = ["creator_gift", "replacement", "event_gift", "event_stock"];
const DAYS = 30;

function salesCash(orders, costs) {
    const d2c = orders.filter(o => o.channel !== "wholesale" && o.channel !== "event");
    const sold = d2c.filter(o => SALE.includes(o.status) && !NOT_SALES.includes(o.payment_method));
    const gross = sold.reduce((a, o) => a + Number(o.amount_paise || 0) / 100, 0);
    const m = contributionMargins(d2c, costs, 0, DAYS).d2c;
    const costsOut = m.packaging + m.shipping + m.payment_fees; // gift product cost is stock already paid for
    return {
        days: DAYS, orders: m.orders, gross: Math.round(gross), net_of_gst: m.net_revenue,
        packaging: m.packaging, shipping: m.shipping, payment_fees: m.payment_fees,
        cash_per_day: Math.round((gross - costsOut) / DAYS),
        cash_per_day_after_gst: Math.round((m.net_revenue - costsOut) / DAYS),
    };
}

async function codPipeline(sb) {
    const { data, error } = await sb.from("orders").select("amount_paise, amount_paid_paise")
        .eq("payment_method", "cod").in("status", ["cod_unpaid", "shipped"]);
    if (error) throw error;
    return { orders: data.length, amount: Math.round(data.reduce((a, o) => a + (Number(o.amount_paise) - Number(o.amount_paid_paise || 0)) / 100, 0)) };
}

function cleanSettings(s) {
    const n = v => (v === "" || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
    const day = v => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? v : null);
    return {
        bank_balance: n(s.bank_balance), balance_as_of: day(s.balance_as_of),
        fixed_per_month: n(s.fixed_per_month) ?? 64500, meta_per_day: n(s.meta_per_day) ?? 0,
        sales_growth_pct: n(s.sales_growth_pct) ?? 0, cushion: n(s.cushion) ?? 0,
        gst_cash: !!s.gst_cash,
        one_offs: (Array.isArray(s.one_offs) ? s.one_offs : []).slice(0, 40).map(o => ({
            label: String(o.label || "").slice(0, 80), amount: n(o.amount) || 0, date: day(o.date), dir: o.dir === "in" ? "in" : "out",
        })).filter(o => o.label && o.amount && o.date),
    };
}

exports.handler = async (event) => {
    if (adminRole(getTokenFromEvent(event)) !== "owner") return json(401, { error: "Unauthorized" });
    const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
    try {
        if (event.httpMethod === "POST") {
            const settings = cleanSettings((JSON.parse(event.body || "{}").settings) || {});
            const { error } = await sb.from("finance_settings").upsert({ id: 1, settings, updated_at: new Date().toISOString() });
            if (error) throw error;
            return json(200, { ok: true, settings });
        }
        const since = new Date(Date.now() - DAYS * 864e5).toISOString();
        const [set, ord, costs, owed, cod] = await Promise.all([
            sb.from("finance_settings").select("settings, updated_at").eq("id", 1).maybeSingle(),
            sb.from("orders").select("status, payment_method, channel, amount_paise, items, shipping_address, shipping_cost_paise, created_at").gte("created_at", since),
            sb.from("product_costs").select("product_id, landed_cost_paise, packaging_paise, gst_rate"),
            loadOwed(sb),
            codPipeline(sb),
        ]);
        for (const r of [set, ord, costs]) if (r.error) throw r.error;
        return json(200, {
            settings: cleanSettings((set.data && set.data.settings) || {}),
            settings_updated_at: set.data && set.data.updated_at,
            sales: salesCash(ord.data, costs.data),
            owed, cod,
        });
    } catch (err) {
        console.error("admin-cash:", err);
        return json(500, { error: err.message });
    }
};

exports._test = { salesCash, cleanSettings };
