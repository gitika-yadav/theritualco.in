// netlify/functions/admin-waitlist.js
// /admin/waitlist: launch "notify me" demand by product, weight and colour.
// Reads the Waitlist tab of the signup Google Sheet (columns: name, email, phone,
// colour, time, ip, source). Launch rows have source "launch:<slug>[:<weight>]". Owner only.

const { google } = require("googleapis");
const { adminRole, getTokenFromEvent } = require("./shared/verify-admin-token");
const { INCOMING } = require("./shared/incoming-stock");

const json = (statusCode, body) => ({ statusCode, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify(body) });

// Launch page slug → inventory product ids (by weight where it matters)
const LAUNCHES = {
    "the-ritual-weighted-ring": { name: "Weighted Ring", weights: { "5lb": "weighted-ring-1", "8lb": "weighted-ring-2", "10lb": "weighted-ring-3" } },
    "the-ritual-bar":   { name: "The Ritual Bar",   product_id: "barbell-curve-7.5kg" },
    "the-ritual-bands": { name: "The Ritual Bands", product_id: "resistance-bands" },
    "the-ritual-loops": { name: "The Ritual Loops", product_id: "resistance-loops" },
};
const COLOURS = ["Black", "Cream", "Pink", "Coffee"];

function normColour(c) {
    const s = String(c || "").toLowerCase();
    if (s.startsWith("black") || s.includes("onyx")) return "Black";
    if (s.startsWith("cream") || s.includes("vanilla")) return "Cream";
    if (s.startsWith("pink") || s.includes("strawberry")) return "Pink";
    if (s.startsWith("coffee") || s.includes("oat") || s.includes("latte")) return "Coffee";
    return "Any";
}

function summarise(rows) {
    const people = [], products = {};
    let general = 0;
    Object.entries(LAUNCHES).forEach(([slug, l]) => {
        products[slug] = { slug, name: l.name, total: 0, unique: 0, colours: {}, weights: {}, daily: {}, incoming: {} };
        const ids = l.weights ? Object.values(l.weights) : [l.product_id];
        INCOMING.filter(i => ids.includes(i.product_id)).forEach(i => {
            products[slug].incoming[i.colour] = (products[slug].incoming[i.colour] || 0) + i.qty;
        });
    });
    const seen = {};
    rows.forEach(r => {
        const [name, email, phone, colour, time, , source] = r;
        const src = String(source || "");
        if (!src.startsWith("launch:")) { general++; return; }
        const [, slug, weight] = src.split(":");
        const p = products[slug];
        if (!p) return;
        const c = normColour(colour);
        const day = time ? new Date(time).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }) : null;
        p.total++;
        const who = (email || phone || name || "").toLowerCase();
        seen[slug] = seen[slug] || new Set();
        if (!seen[slug].has(who)) { seen[slug].add(who); p.unique++; }
        p.colours[c] = (p.colours[c] || 0) + 1;
        if (weight) p.weights[weight] = (p.weights[weight] || 0) + 1;
        if (day) p.daily[day] = (p.daily[day] || 0) + 1;
        people.push({ name, email, phone, colour: c, weight: weight || null, product: p.name, slug, at: time });
    });
    people.sort((a, b) => new Date(b.at) - new Date(a.at));
    return { products: Object.values(products), people, general_waitlist: general, colours: COLOURS };
}

exports.handler = async (event) => {
    if (adminRole(getTokenFromEvent(event)) !== "owner") return json(401, { error: "Unauthorized" });
    try {
        const creds = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT || "{}");
        const auth = new google.auth.JWT(creds.client_email, null, creds.private_key, ["https://www.googleapis.com/auth/spreadsheets.readonly"]);
        const sheets = google.sheets({ version: "v4", auth });
        const res = await sheets.spreadsheets.values.get({ spreadsheetId: process.env.SHEET_ID, range: "Waitlist!A:G" });
        const rows = (res.data.values || []).filter(r => r && r[1] && /@/.test(r[1]));
        return json(200, summarise(rows));
    } catch (err) {
        console.error("admin-waitlist:", err);
        return json(500, { error: err.message });
    }
};

exports._test = { summarise, normColour };
