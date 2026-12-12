// Event ops team emails: stock out/back, day-before brief, tasks due, Monday digest.
// Run: node tests/event-ops/event-ops.test.js
const assert = require("assert");
const path = require("path");
const root = path.join(__dirname, "..", "..");
const E = require(path.join(root, "netlify/functions/shared/event-ops.js"));
const T = require(path.join(root, "netlify/functions/shared/team-email.js"));

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log("ok - " + name); };
const today = "2026-12-14"; // a Monday

const plan = { id: "p1", name: "Table by Tatva, MG Road", starts_at: "2026-12-15T03:00:00Z", venue: "Tatva", address: "MG Road", contact_name: "Riya", contact_phone: "98", notes: "Arrive 8 am", status: "planned", day_before_sent_at: null, linked_event_id: null };
const ops = {
    plans: [plan, { ...plan, id: "p2", name: "Later event", starts_at: "2026-12-26T05:00:00Z" }],
    deliverables: [
        { id: "d1", plan_id: "p1", title: "Pack mats", kind: "pack", owner: "Marketing", due_date: "2026-12-13", status: "open", reminded_on: null },
        { id: "d2", plan_id: "p1", title: "Shoot reels", kind: "content", owner: "Marketing", due_date: "2026-12-15", status: "open", reminded_on: null },
        { id: "d3", plan_id: "p1", title: "Confirm time", kind: "logistics", due_date: "2026-12-12", status: "done", reminded_on: null },
        { id: "d4", plan_id: "p2", title: "Today task", kind: "other", due_date: "2026-12-14", status: "open", reminded_on: "2026-12-14" },
    ],
    stockOut: [{ event_name: "table by tatva, mg road ", product_name: "The Ritual Mat", color: "Cream", qty_leased: 20, qty_returned: 0, date_out: "2026-12-01", status: "out" }],
    events: [{ id: "e1", title: "Sunday Pilates", starts_at: "2026-12-20T03:30:00Z", venue_name: "Lodhi", capacity: 20 }],
    bookings: { e1: 7 },
};

ok("stock out email totals pieces and uses colour names", () => {
    const m = E.stockOutEmail("Tatva", [{ product_name: "The Ritual Mat", color: "Cream", qty_leased: 20 }, { product_name: "The Ritual Mat", color: "Black", qty_leased: 2 }], { date_out: "2026-12-11" });
    assert.ok(m.subject.includes("22 pieces"));
    assert.ok(m.html.includes("Vanilla Cream") && m.html.includes("Onyx Black"));
});

ok("stock back email flags damaged, missing and still out", () => {
    const m = E.stockBackEmail([{ event_name: "Tatva", product_name: "Mat", color: "Cream", qty_leased: 20, qty_returned: 17, qty_damaged: 1, qty_missing: 1 }], {});
    assert.ok(m.subject.includes("1 damaged") && m.subject.includes("1 missing") && m.subject.includes("1 still out"));
    const clean = E.stockBackEmail([{ event_name: "Tatva", product_name: "Mat", color: "Cream", qty_leased: 2, qty_returned: 2 }], {});
    assert.ok(clean.subject.includes("all accounted for"));
});

ok("day-before brief only for tomorrow's unsent plan, with matching stock", () => {
    const b = E.dayBeforeBriefs(ops, today);
    assert.strictEqual(b.length, 1);
    assert.strictEqual(b[0].plan.id, "p1");
    assert.ok(b[0].html.includes("20 out"));          // stock matched by name, case/space-insensitive
    assert.ok(b[0].html.includes("Arrive 8 am"));
    assert.strictEqual(E.dayBeforeBriefs({ ...ops, plans: [{ ...plan, day_before_sent_at: "x" }] }, today).length, 0);
    assert.strictEqual(E.dayBeforeBriefs(ops, "2026-12-13").length, 0);
});

ok("tasks due: overdue + today, skips done and already reminded today", () => {
    const d = E.overdueDeliverables(ops, today);
    assert.deepStrictEqual(d.ids, ["d1"]);
    assert.ok(d.subject.includes("1 late"));
    assert.strictEqual(E.overdueDeliverables({ ...ops, deliverables: [] }, today), null);
});

ok("weekly digest lists upcoming plans + unlinked events, stock out and open tasks", () => {
    const w = E.weeklyDigest(ops, today);
    assert.ok(w.html.includes("Table by Tatva") && w.html.includes("Later event") && w.html.includes("Sunday Pilates"));
    assert.ok(w.html.includes("7/20 booked"));
    assert.ok(w.html.includes("13d"));                 // stock out since 1 Dec, flagged red (>7d)
    assert.ok(w.subject.includes("3 coming up"));
});

ok("team email goes to marketing@ with owner CC by default (dry run)", async () => {
    const r = await T.sendTeamEmail("s", "h", { dry: true });
    assert.strictEqual(r.to, "marketing@theritualco.in");
    assert.strictEqual(r.cc, "theritualcoofficial@gmail.com");
});

console.log(`\n${n} checks passed`);
