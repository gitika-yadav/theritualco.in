// netlify/functions/event-ops.js
// Daily event emails to the marketing team (CC owner). Runs on Netlify's
// scheduler at 9:00 am IST (see netlify.toml), so it needs no outside cron.
//   - Day-before brief for each planned event happening tomorrow
//   - Event tasks due today / overdue (once a day)
//   - Mondays: the two-week events digest
// Manual run / preview:
//   GET /.netlify/functions/event-ops?secret=<EVENT_REMINDER_SECRET|CART_REMINDER_SECRET>&dry=1[&digest=1]

const { createClient } = require("@supabase/supabase-js");
const { loadOps, dayBeforeBriefs, overdueDeliverables, weeklyDigest } = require("./shared/event-ops");
const { sendTeamEmail, istToday } = require("./shared/team-email");

exports.handler = async (event) => {
    // Netlify scheduled invocations come as a POST with a next_run body and no query string.
    const q = (event && event.queryStringParameters) || {};
    const scheduled = !!(event && event.body && String(event.body).includes("next_run"));
    if (!scheduled) {
        const secret = process.env.EVENT_REMINDER_SECRET || process.env.CART_REMINDER_SECRET || process.env.BRIEFING_SECRET;
        if (!secret || q.secret !== secret) return { statusCode: 401, body: "Unauthorised" };
    }
    const dry = q.dry === "1";
    const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
    const today = istToday();
    const isMonday = new Date(today + "T12:00:00+05:30").getDay() === 1;
    const report = { today, briefs: [], due: null, digest: null };

    try {
        const ops = await loadOps(sb);

        for (const b of dayBeforeBriefs(ops, today)) {
            await sendTeamEmail(b.subject, b.html, { dry });
            if (!dry) await sb.from("event_plans").update({ day_before_sent_at: new Date().toISOString() }).eq("id", b.plan.id);
            report.briefs.push(b.subject);
        }

        const due = overdueDeliverables(ops, today);
        if (due) {
            await sendTeamEmail(due.subject, due.html, { dry });
            if (!dry) await sb.from("event_deliverables").update({ reminded_on: today }).in("id", due.ids);
            report.due = due.subject;
        }

        if (isMonday || q.digest === "1") {
            const d = weeklyDigest(ops, today);
            await sendTeamEmail(d.subject, d.html, { dry });
            report.digest = d.subject;
            if (dry && q.html === "1") return { statusCode: 200, headers: { "Content-Type": "text/html" }, body: d.html };
        }

        return { statusCode: 200, headers: { "Content-Type": "application/json" }, body: JSON.stringify(report) };
    } catch (e) {
        console.error("[EVENT_OPS]", e.message);
        return { statusCode: 500, body: JSON.stringify({ error: e.message, ...report }) };
    }
};
