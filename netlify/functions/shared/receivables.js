// netlify/functions/shared/receivables.js
// Money owed to the business, shared by /admin/receivables and /admin/cash.
//
//   Owed     = orders with amount_paid_paise set and below the order amount
//              (studio / manual orders record part payments there; a NULL means
//              an older order that was paid in full before part payments existed).
//   COD      = COD orders on their way or delivered but not yet remitted are NOT
//              counted here: Delhivery pays those out on its own cycle.

const DEAD = ["cancelled", "rto", "returned", "pending", "failed"];
const SKIP_PM = ["creator_gift", "event_gift", "event_stock", "replacement", "amazon", "amazon_fba", "amazon_easy_ship"];

function istDay(d) {
    return new Date(d).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

function owedFrom(orders, notes, today) {
    const byId = {};
    (notes || []).forEach(n => { byId[n.order_id] = n; });
    today = today || istDay(Date.now());
    return (orders || [])
        .filter(o => !DEAD.includes(o.status) && !SKIP_PM.includes(o.payment_method))
        // Under ₹1 left is rounding (orders can be ₹28,425.60), not money owed.
        .filter(o => o.amount_paid_paise != null && Number(o.amount_paise || 0) - Number(o.amount_paid_paise) >= 100)
        .map(o => {
            const n = byId[o.id] || {};
            const day = istDay(o.created_at);
            const age = Math.round((new Date(today + "T12:00:00+05:30") - new Date(day + "T12:00:00+05:30")) / 864e5);
            return {
                id: o.id, name: o.guest_name, phone: o.guest_phone, channel: o.channel, status: o.status,
                date: day, days_outstanding: age,
                amount: Math.round(Number(o.amount_paise) / 100),
                paid: Math.round(Number(o.amount_paid_paise) / 100),
                due: Math.round((Number(o.amount_paise) - Number(o.amount_paid_paise)) / 100),
                items: (o.items || []).map(i => `${(i.product_name || i.product_id).replace(/\s*\(.*\)$/, "")}${i.color && i.color !== "-" ? " " + String(i.color).replace("Coffee", "Oat Latte").toLowerCase() : ""}${i.quantity > 1 ? " ×" + i.quantity : ""}`).join(", "),
                expected_on: n.expected_on || null, note: n.note || null, last_reminded_at: n.last_reminded_at || null,
            };
        })
        .sort((a, b) => b.days_outstanding - a.days_outstanding);
}

async function loadOwed(sb) {
    const [ord, notes] = await Promise.all([
        sb.from("orders").select("id, created_at, guest_name, guest_phone, channel, status, payment_method, amount_paise, amount_paid_paise, items")
            .not("amount_paid_paise", "is", null),
        sb.from("receivable_notes").select("order_id, expected_on, note, last_reminded_at"),
    ]);
    if (ord.error) throw ord.error;
    if (notes.error) throw notes.error;
    return owedFrom(ord.data, notes.data);
}

module.exports = { owedFrom, loadOwed, istDay };
