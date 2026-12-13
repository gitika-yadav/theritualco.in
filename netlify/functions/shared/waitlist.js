// netlify/functions/shared/waitlist.js
// The waitlist lives in Supabase (table `waitlist`), moved from the "Waitlist" tab of the
// Google Sheet in Dec 2026. One row per signup: homepage signups once per person, launch
// "notify me" signups (source "launch:<slug>[:<weight>]") once per product interest.

const COLUMNS = "name, email, phone, color, source, ip, created_at, unsubscribed_at";

// All signups, oldest first, as rows shaped like the old sheet:
// [name, email, phone, colour, time, ip, source]
async function sheetRows(sb) {
    const out = [];
    for (let from = 0; ; from += 1000) {
        const { data, error } = await sb.from("waitlist").select(COLUMNS).order("created_at", { ascending: true }).range(from, from + 999);
        if (error) throw error;
        (data || []).forEach(r => out.push([r.name, r.email, r.phone, r.color, r.created_at, r.ip, r.source]));
        if (!data || data.length < 1000) break;
    }
    return out;
}

// Distinct people still subscribed, for newsletters: [{ name, email }]
async function subscribers(sb) {
    const seen = new Set(), out = [];
    for (let from = 0; ; from += 1000) {
        const { data, error } = await sb.from("waitlist").select("name, email").is("unsubscribed_at", null).order("created_at", { ascending: true }).range(from, from + 999);
        if (error) throw error;
        (data || []).forEach(r => {
            const e = String(r.email || "").trim().toLowerCase();
            if (!e || seen.has(e)) return;
            seen.add(e); out.push({ name: r.name || "", email: e });
        });
        if (!data || data.length < 1000) break;
    }
    return out;
}

// Number of distinct people on the list.
async function countPeople(sb) {
    return (await subscribers(sb)).length;
}

// Already on the general list (same email or phone)? Launch signups skip this check.
async function alreadyListed(sb, email, phone) {
    // Two plain equality lookups (emails are stored lower-case), never a filter string built from input.
    for (const [col, val] of [["email", email], ["phone", phone]]) {
        if (!val) continue;
        const { data, error } = await sb.from("waitlist").select("id, source").eq(col, val).limit(20);
        if (error) throw error;
        if ((data || []).some(r => !String(r.source || "").startsWith("launch:"))) return true;
    }
    return false;
}

module.exports = { sheetRows, subscribers, countPeople, alreadyListed };
