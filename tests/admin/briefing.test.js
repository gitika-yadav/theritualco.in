// Morning briefing: flags, to-pack, money owed, low stock, carts.
// Run: node tests/admin/briefing.test.js
const assert = require("assert");
const B = require("../../netlify/functions/shared/briefing.js");

const now = Date.parse("2026-12-18T01:30:00Z"); // 7:00 AM IST, 18 Dec
const ago = h => new Date(now - h * 3600e3).toISOString();
const o = (id, extra) => ({ id, guest_name: id, channel: "retail", payment_method: "online", amount_paise: 100000, created_at: ago(100), items: [{ product_name: "Ball", quantity: 1 }], ...extra });
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

const orders = [
    o("fresh-paid", { status: "paid", created_at: ago(5) }),
    o("old-paid", { status: "paid", created_at: ago(60) }),
    o("b2b-unshipped", { status: "paid", channel: "wholesale", payment_method: "unpaid", amount_paid_paise: 0, created_at: ago(24 * 130) }),
    o("b2b-delivered-owing", { status: "delivered", channel: "wholesale", payment_method: "wholesale", amount_paid_paise: 0, delivered_at: ago(24 * 6) }),
    o("not-picked", { status: "shipped", courier: "Delhivery", tracking_number: "1", shipped_at: ago(48), delivery_status: "Manifested · Faridabad", delivery_checked_at: ago(2) }),
    o("just-booked", { status: "shipped", courier: "Delhivery", tracking_number: "2", shipped_at: ago(10), delivery_status: "Manifested · Faridabad", delivery_checked_at: ago(2) }),
    o("moving", { status: "shipped", courier: "Delhivery", tracking_number: "3", shipped_at: ago(48), delivery_status: "In Transit · Agra", delivery_checked_at: ago(2) }),
    o("slow", { status: "shipped", courier: "Delhivery", tracking_number: "4", shipped_at: ago(24 * 8), delivery_status: "Pending · Sewri", delivery_checked_at: ago(2) }),
    o("rto", { status: "shipped", courier: "Delhivery", tracking_number: "5", shipped_at: ago(24 * 3), delivery_status: "RTO · Mayapuri", delivery_checked_at: ago(2) }),
    o("hand", { status: "shipped", courier: "Blue Dart", tracking_number: "D1", shipped_at: ago(24 * 6) }),
    o("cod-on-way", { status: "shipped", payment_method: "cod", courier: "Delhivery", tracking_number: "6", shipped_at: ago(20), delivery_status: "In Transit · X", delivery_checked_at: ago(2) }),
    o("cod-unshipped", { status: "paid", payment_method: "cod", created_at: ago(3) }),
    o("gift", { status: "delivered", payment_method: "creator_gift", amount_paise: 0 }),
];

const flags = B.computeFlags(orders, now);
const flagged = id => flags.find(f => f.id === id);
ok(!flagged("fresh-paid"), "paid 5h ago is not late");
ok(flagged("old-paid") && /not shipped/.test(flagged("old-paid").text), "paid 60h ago is flagged");
ok(flagged("b2b-unshipped").level === "high" && /B2B/.test(flagged("b2b-unshipped").text), "old B2B order flagged high");
ok(flagged("not-picked") && /hasn't picked it up/.test(flagged("not-picked").text), "manifested for 48h = not picked up");
ok(!flagged("just-booked"), "manifested 10h ago is fine");
ok(!flagged("moving"), "in transit 2 days is fine");
ok(flagged("slow") && /in transit 8 days/.test(flagged("slow").text), "8 days in transit is flagged");
ok(flagged("rto").level === "high" && /RTO/.test(flagged("rto").text), "RTO scan is flagged");
ok(flagged("hand") && /Blue Dart/.test(flagged("hand").text), "non-Delhivery parcel after 5 days needs a manual check");
ok(flags[0].level === "high", "high flags come first");

// Sync stopped
const stale = B.computeFlags([o("s", { status: "shipped", courier: "Delhivery", tracking_number: "9", shipped_at: ago(20), delivery_status: "In Transit · X", delivery_checked_at: ago(30) })], now);
ok(stale.some(f => /tracking hasn't updated/.test(f.text)), "stale Delhivery sync is flagged");

// To pack: oldest first, B2B owed shown, COD tagged not owed
const pack = B.toPack(orders, now);
ok(pack[0].id === "b2b-unshipped" && pack[0].owed === 1000 && pack[0].b2b, "oldest B2B first with amount owed");
ok(pack.find(p => p.id === "cod-unshipped").cod && pack.find(p => p.id === "cod-unshipped").owed === 0, "COD not shown as unpaid");
ok(!pack.some(p => p.id === "not-picked"), "shipped orders are not in the pack list");

// Money owed: B2B both delivered and undelivered listed, COD summed, gifts ignored
const owed = B.moneyOwed(orders, now);
ok(owed.list.some(r => r.id === "b2b-unshipped" && r.where === "not shipped yet"), "unshipped B2B is owed");
ok(owed.list.some(r => r.id === "b2b-delivered-owing" && /^delivered/.test(r.where)), "delivered B2B still owing is listed");
ok(owed.cod.count === 2 && owed.cod.amount === 2000, "COD orders summed, not listed");
ok(!owed.list.some(r => r.id === "gift"), "gifts never owe money");
ok(owed.total === 4000 && owed.people === 2, "total and people count");

// Low stock with the Oat Latte reserve of 3
const inv = [
    ...["Coffee", "Pink"].flatMap(c => [
        ["yoga-mat-5mm", c === "Coffee" ? 8 : 30], ["pilates-ring", 20], ["pilates-ball", 20], ["capsule-1kg", 20], ["capsule-2kg", 20],
        ["ankle-weights-2lb", c === "Coffee" ? 3 : 20], ["yoga-block", 20], ["yoga-belt", 20],
    ].map(([pid, stock]) => ({ product_id: pid, product_name: pid, color: c, stock, sold: 1, active: true }))),
    { product_id: "yoga-belt", product_name: "belt", color: "Cream", stock: 20, sold: 1, active: true },
];
const st = B.lowStock(inv);
ok(st.items.some(i => i.name === "ankle-weights-2lb" && i.color === "Oat Latte" && i.left === 0 && i.held === 3), "Oat Latte cuffs sold out with 3 held back");
ok(st.items.some(i => i.name === "yoga-mat-5mm" && i.left === 5), "mat at 5 sellable is low");
ok(!st.items.some(i => i.color === "Strawberry Milk"), "healthy colours not listed");
ok(st.kitsOut.some(k => k.kit === "Pilates Complete Kit" && k.color === "Oat Latte") && !st.kitsOut.some(k => k.kit === "Pilates Starter Kit"), "kits needing cuffs are out, Starter is fine");

// Carts: skip converted-later, too fresh and too old
const sessions = [
    { name: "Chase me", email: "a@x.com", phone: "9000000001", total: 2398, token: "t1", created_at: ago(18) },
    { name: "Bought later", email: "b@x.com", phone: "9000000002", total: 999, token: "t2", created_at: ago(20) },
    { name: "Too fresh", email: "c@x.com", total: 999, token: "t3", created_at: ago(0.5) },
    { name: "Too old", email: "d@x.com", total: 999, token: "t4", created_at: ago(80) },
];
const carts = B.cartsToChase(sessions, [o("later", { status: "paid", guest_phone: "+91 90000 00002", created_at: ago(19) })], now);
ok(carts.length === 1 && carts[0].name === "Chase me" && /restore=t1$/.test(carts[0].link), "only the real abandoned cart, with its restore link");

// Yesterday (17 Dec IST)
const y = B.yesterday([
    o("y1", { status: "shipped", created_at: "2026-12-17T05:00:00Z", amount_paise: 929900 }),
    o("y2", { status: "paid", created_at: "2026-12-17T17:00:00Z", amount_paise: 99900 }), // 10:30 pm IST
    o("y3", { status: "pending", created_at: "2026-12-17T06:00:00Z" }),
    o("y4", { status: "paid", created_at: "2026-12-17T19:00:00Z" }), // 12:30 am IST on the 18th
], now);
ok(y.orders === 2 && y.revenue === 10298, "yesterday counts IST day, skips pending");

console.log(`briefing: ${n} checks passed`);
