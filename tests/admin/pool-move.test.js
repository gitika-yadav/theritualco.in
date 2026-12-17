// Moving stock into the event pool takes it off website stock (and back).
// Run: node tests/admin/pool-move.test.js
const assert = require("assert"), Module = require("module");
process.env.ADMIN_PASSWORD = "owner-pass-123";
const T = {
    inventory: [{ sku: "DMB-PNK-1KG", product_id: "capsule-1kg", color: "Pink", stock: 45 }],
    event_pool_moves: [], event_inventory: [], admin_activity: [],
};
const log = [];
let failInsert = false;
const realLoad = Module._load;
Module._load = function (req, ...rest) {
    if (req === "@supabase/supabase-js") return { createClient: () => ({
        from(t) {
            let rows = [...(T[t] || [])], ins = null;
            const q = {
                select() { return q; }, order() { return q; },
                eq(k, v) { rows = rows.filter(r => r[k] === v); return q; },
                ilike(k, v) { rows = rows.filter(r => String(r[k]).toLowerCase() === String(v).toLowerCase()); return q; },
                insert(r) { ins = { id: (T[t] || []).length + 1, ...r }; return q; },
                maybeSingle() { return Promise.resolve({ data: rows[0] || null, error: null }); },
                single() {
                    if (ins && t === "event_pool_moves" && failInsert) return Promise.resolve({ data: null, error: { message: "insert failed" } });
                    if (ins) { (T[t] = T[t] || []).push(ins); return Promise.resolve({ data: ins, error: null }); }
                    return Promise.resolve({ data: rows[0] || null, error: null });
                },
                then(res, rej) { if (ins) { (T[t] = T[t] || []).push(ins); } return Promise.resolve({ data: rows, error: null }).then(res, rej); },
            };
            return q;
        },
        rpc(name, a) {
            assert.strictEqual(name, "adjust_stock");
            const r = T.inventory.find(x => x.sku === a.p_sku);
            r.stock = Math.max(0, r.stock + a.p_qty);
            log.push(a);
            return Promise.resolve({ data: r.stock, error: null });
        },
    }) };
    return realLoad.call(this, req, ...rest);
};
const auth = require("../../netlify/functions/admin-auth.js");
const fn = require("../../netlify/functions/event-inventory.js");
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
(async () => {
    const { body } = await auth.handler({ httpMethod: "POST", body: JSON.stringify({ password: "owner-pass-123" }) });
    const token = JSON.parse(body).token;
    const call = b => fn.handler({ httpMethod: "POST", headers: { "x-admin-token": token }, body: JSON.stringify({ action: "pool_move", product_id: "capsule-1kg", product_name: "Capsule Dumbbells 1kg", color: "Pink", ...b }) });
    const stock = () => T.inventory[0].stock;

    let r = await call({ qty: 10, note: "Mercedes event" });
    ok(r.statusCode === 200 && stock() === 35, "adding 10 to the pool takes 10 off stock");
    ok(T.event_pool_moves.length === 1 && T.event_pool_moves[0].qty === 10, "pool move recorded");
    ok(/Moved to event pool: Mercedes event/.test(log[0].p_reason) && log[0].p_actor, "stock log has a reason and who did it");

    r = await call({ qty: -4 });
    ok(r.statusCode === 200 && stock() === 39, "taking 4 out of the pool puts them back in stock");

    r = await call({ qty: 50 });
    ok(r.statusCode === 400 && stock() === 39 && T.event_pool_moves.length === 2, "can't move more than is in stock");

    r = await call({ qty: -20 });
    ok(r.statusCode === 400 && stock() === 39, "can't take out more than the pool holds");

    failInsert = true;
    r = await call({ qty: 5 });
    ok(r.statusCode === 500 && stock() === 39, "stock change is undone if the pool move fails to save");

    console.log(`pool-move: ${n} checks passed`);
})().catch(e => { console.error(e); process.exit(1); });
