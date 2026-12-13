// Public: how many people are on the waitlist (distinct, still subscribed). Supabase `waitlist`.
const { createClient } = require("@supabase/supabase-js");
const { countPeople } = require("./shared/waitlist");

exports.handler = async () => {
    try {
        const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
        return { statusCode: 200, headers: { "Cache-Control": "public, max-age=300" }, body: JSON.stringify({ count: await countPeople(sb) }) };
    } catch (err) {
        return { statusCode: 500, body: JSON.stringify({ count: 0 }) };
    }
};
