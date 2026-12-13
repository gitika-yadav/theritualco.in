// Waitlist in Supabase: sheet-shaped rows for /admin/waitlist, distinct subscribers for newsletters,
// and duplicate checks that ignore launch "notify me" rows.
// Run: node tests/waitlist/waitlist.test.js
const path = require("path");
const assert = require("assert");
const wl = require(path.join(__dirname, "..", "..", "netlify/functions/shared/waitlist.js"));

const ROWS = [
    { id: 1, name: "Asha", email: "asha@x.in", phone: "9000000001", color: "Pink", source: null, ip: "1.1.1.1", created_at: "2026-01-01T00:00:00Z", unsubscribed_at: null },
    { id: 2, name: "Asha", email: "asha@x.in", phone: "9000000001", color: "Coffee", source: "launch:the-ritual-bar", ip: "1.1.1.1", created_at: "2026-02-01T00:00:00Z", unsubscribed_at: null },
    { id: 3, name: "Bina", email: "bina@x.in", phone: "9000000002", color: null, source: "launch:the-ritual-bands", ip: null, created_at: "2026-03-01T00:00:00Z", unsubscribed_at: null },
    { id: 4, name: "Chet", email: "chet@x.in", phone: "9000000003", color: null, source: null, ip: null, created_at: "2026-04-01T00:00:00Z", unsubscribed_at: "2026-05-01T00:00:00Z" },
];

// Minimal fake of the supabase-js chain used by shared/waitlist.js
function fakeSb() {
    return {
        from() {
            let rows = ROWS.slice();
            const q = {
                select() { return q; },
                order(col, o) { rows.sort((a, b) => (a[col] < b[col] ? -1 : 1) * (o && o.ascending === false ? -1 : 1)); return q; },
                is(col, v) { rows = rows.filter(r => r[col] === v); return q; },
                eq(col, v) { rows = rows.filter(r => r[col] === v); return q; },
                range(a, b) { rows = rows.slice(a, b + 1); return q; },
                limit(n) { rows = rows.slice(0, n); return q; },
                then(res) { res({ data: rows, error: null }); },
            };
            return q;
        },
    };
}

let n = 0;
const ok = async (name, fn) => { await fn(); n++; console.log("ok -", name); };

(async () => {
    await ok("rows come back shaped like the old sheet: name, email, phone, colour, time, ip, source", async () => {
        const rows = await wl.sheetRows(fakeSb());
        assert.strictEqual(rows.length, 4);
        assert.deepStrictEqual(rows[1], ["Asha", "asha@x.in", "9000000001", "Coffee", "2026-02-01T00:00:00Z", "1.1.1.1", "launch:the-ritual-bar"]);
    });
    await ok("newsletter subscribers: one per email, unsubscribed people left out", async () => {
        const subs = await wl.subscribers(fakeSb());
        assert.deepStrictEqual(subs.map(s => s.email), ["asha@x.in", "bina@x.in"]);
        assert.strictEqual(await wl.countPeople(fakeSb()), 2);
    });
    await ok("duplicate check: general signup counts, launch-only signups don't", async () => {
        assert.strictEqual(await wl.alreadyListed(fakeSb(), "asha@x.in", "9999999999"), true);
        assert.strictEqual(await wl.alreadyListed(fakeSb(), "bina@x.in", "9000000002"), false);
        assert.strictEqual(await wl.alreadyListed(fakeSb(), "new@x.in", "9000000003"), true); // phone match on a general row
    });
    console.log(`\n${n} checks passed`);
})().catch(e => { console.error(e); process.exit(1); });
