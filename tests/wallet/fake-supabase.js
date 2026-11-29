// A small stand-in for @supabase/supabase-js that runs every query against a
// real local PostgreSQL (via psql), so the Netlify functions are tested
// together with the wallet migration and its trigger.
const { execFileSync } = require("child_process");

const PSQL = process.env.WALLET_PSQL ? JSON.parse(process.env.WALLET_PSQL) : null;

function sql(text) {
    if (!PSQL) throw new Error("WALLET_PSQL not set");
    const out = execFileSync(PSQL[0], [...PSQL.slice(1), "-At", "-v", "ON_ERROR_STOP=1", "-c", text], {
        encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    });
    return out.trim();
}

const lit = (v) => {
    if (v === null || v === undefined) return "null";
    if (typeof v === "number") return String(v);
    if (typeof v === "boolean") return v ? "true" : "false";
    if (typeof v === "object") return "'" + JSON.stringify(v).replace(/'/g, "''") + "'";
    return "'" + String(v).replace(/'/g, "''") + "'";
};
const ident = (c) => '"' + String(c).replace(/"/g, '""') + '"';

class Query {
    constructor(table) {
        this.table = table; this.op = "select"; this.where = []; this.orderBy = ""; this.lim = "";
        this.returning = false; this.mode = "many";
    }
    select() { if (this.op !== "select") this.returning = true; return this; }
    insert(v) { this.op = "insert"; this.val = v; return this; }
    update(v) { this.op = "update"; this.val = v; return this; }
    eq(c, v) { this.where.push(`${ident(c)} = ${lit(v)}`); return this; }
    neq(c, v) { this.where.push(`${ident(c)} <> ${lit(v)}`); return this; }
    gt(c, v) { this.where.push(`${ident(c)} > ${lit(v)}`); return this; }
    gte(c, v) { this.where.push(`${ident(c)} >= ${lit(v)}`); return this; }
    lt(c, v) { this.where.push(`${ident(c)} < ${lit(v)}`); return this; }
    lte(c, v) { this.where.push(`${ident(c)} <= ${lit(v)}`); return this; }
    is(c, v) { this.where.push(`${ident(c)} is ${v === null ? "null" : lit(v)}`); return this; }
    not(c, op, v) { this.where.push(`not (${ident(c)} ${op} ${v === null ? "null" : lit(v)})`); return this; }
    in(c, arr) { this.where.push(arr.length ? `${ident(c)} in (${arr.map(lit).join(",")})` : "false"); return this; }
    order(c, o) { this.orderBy = ` order by ${ident(c)} ${o && o.ascending === false ? "desc" : "asc"}`; return this; }
    limit(n) { this.lim = ` limit ${Number(n)}`; return this; }
    single() { this.mode = "single"; return this; }
    maybeSingle() { this.mode = "maybe"; return this; }

    build() {
        const t = `public.${ident(this.table)}`;
        const w = this.where.length ? " where " + this.where.join(" and ") : "";
        if (this.op === "select") return `select coalesce(json_agg(x), '[]') from (select * from ${t}${w}${this.orderBy}${this.lim}) x`;
        const rows = Array.isArray(this.val) ? this.val : [this.val];
        if (this.op === "insert") {
            const cols = Object.keys(rows[0]);
            const c = cols.map(ident).join(",");
            return `with x as (insert into ${t} (${c}) select ${c} from json_populate_recordset(null::${t}, ${lit(rows)}) returning *) select coalesce(json_agg(x), '[]') from x`;
        }
        const cols = Object.keys(rows[0]);
        const c = cols.map(ident).join(",");
        return `with x as (update ${t} set (${c}) = (select ${c} from json_populate_record(null::${t}, ${lit(rows[0])}))${w} returning *) select coalesce(json_agg(x), '[]') from x`;
    }

    run() {
        let data;
        try { data = JSON.parse(sql(this.build())); }
        catch (e) { return { data: null, error: { message: String(e.stderr || e.message) } }; }
        if (this.op !== "select" && !this.returning) return { data: null, error: null };
        if (this.mode === "single") return data.length === 1 ? { data: data[0], error: null } : { data: null, error: { message: `expected 1 row, got ${data.length}` } };
        if (this.mode === "maybe") return { data: data[0] || null, error: null };
        return { data, error: null };
    }
    then(resolve, reject) { try { resolve(this.run()); } catch (e) { reject(e); } }
}

const USERS = new Map(); // token -> user

function createClient() {
    return {
        from: (table) => new Query(table),
        rpc: async (fn, args) => {
            const a = Object.entries(args || {}).map(([k, v]) => `${ident(k)} => ${lit(v)}`).join(", ");
            try {
                const rows = JSON.parse(sql(`select coalesce(json_agg(x), '[]') from public.${ident(fn)}(${a}) x`));
                if (rows.length === 1 && (rows[0] === null || typeof rows[0] !== "object")) return { data: rows[0], error: null };
                if (rows.length === 1 && Object.keys(rows[0]).length === 1 && fn in rows[0]) return { data: rows[0][fn], error: null };
                return { data: rows, error: null };
            } catch (e) {
                return { data: null, error: { message: String(e.stderr || e.message) } };
            }
        },
        auth: {
            getUser: async (token) => USERS.has(token)
                ? { data: { user: USERS.get(token) }, error: null }
                : { data: { user: null }, error: { message: "invalid token" } },
            admin: {
                getUserById: async (id) => {
                    for (const u of USERS.values()) if (u.id === id) return { data: { user: u }, error: null };
                    return { data: { user: null }, error: { message: "not found" } };
                },
            },
        },
    };
}

module.exports = { createClient, sql, USERS };
