// netlify/functions/admin-event-plans.js
// Backs /admin/event-plans. Anyone with the events area (owner, staff, ops, marketing).
//   GET                                                    → { plans, deliverables, stock, events }
//   POST {action:"save_plan", id?, name, starts_at, venue, address, contact_name, contact_phone, notes, status, linked_event_id, template?}
//   POST {action:"add_task", plan_id, title, kind, owner, due_date}
//   POST {action:"update_task", id, ...fields}            (status "done"/"open", title, owner, due_date, kind, notes)
//   POST {action:"delete_task", id}
//   POST {action:"send_brief", id}                         → emails the brief for that plan now

const { createClient } = require("@supabase/supabase-js");
const { adminRole, hasArea, getTokenFromEvent } = require("./shared/verify-admin-token");
const { loadOps, dayBeforeBriefs } = require("./shared/event-ops");
const { sendTeamEmail, istDayOf, istAddDays, MARKETING_EMAIL } = require("./shared/team-email");

const json = (statusCode, body) => ({ statusCode, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify(body) });
const clean = (v, max = 500) => { const s = String(v == null ? "" : v).trim(); return s ? s.slice(0, max) : null; };
const KINDS = ["pack", "content", "logistics", "other"];

// Default checklist for a new event; due dates relative to the event day.
const TEMPLATE = [
    { title: "Confirm date, time and setup with the host", kind: "logistics", days: -3 },
    { title: "Pack products and log them in Event stock", kind: "pack", days: -1 },
    { title: "Carry display props, cards and QR code for the website", kind: "pack", days: -1 },
    { title: "Shoot photos and reels at the event", kind: "content", days: 0 },
    { title: "Post event recap on Instagram (reel + stories, tag host)", kind: "content", days: 2 },
    { title: "Count returns and log them in Event stock", kind: "logistics", days: 2 },
    { title: "Send thank-you and photos to the host", kind: "content", days: 3 },
];

exports.handler = async (event) => {
    const role = adminRole(getTokenFromEvent(event));
    if (!role || !hasArea(getTokenFromEvent(event), "events")) return json(401, { error: "Unauthorized" });
    const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

    try {
        if (event.httpMethod === "GET") {
            const ops = await loadOps(sb);
            const { data: all, error } = await sb.from("event_plans").select("*").order("starts_at", { ascending: false }).limit(100);
            if (error) throw error;
            return json(200, { plans: all, deliverables: ops.deliverables, stock: ops.stockOut, events: ops.events, bookings: ops.bookings, team_email: MARKETING_EMAIL });
        }
        if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });
        const b = JSON.parse(event.body || "{}");

        if (b.action === "save_plan") {
            const row = {
                name: clean(b.name, 120), starts_at: b.starts_at || null, venue: clean(b.venue, 200), address: clean(b.address, 300),
                contact_name: clean(b.contact_name, 120), contact_phone: clean(b.contact_phone, 30), notes: clean(b.notes, 2000),
                status: ["planned", "done", "cancelled"].includes(b.status) ? b.status : "planned",
                linked_event_id: b.linked_event_id || null, updated_at: new Date().toISOString(),
            };
            if (!row.name) return json(400, { error: "Give the event a name" });
            if (b.id) {
                const { data: before } = await sb.from("event_plans").select("starts_at").eq("id", b.id).single();
                if (before && before.starts_at !== row.starts_at) row.day_before_sent_at = null; // date moved → brief again
                const { data, error } = await sb.from("event_plans").update(row).eq("id", b.id).select().single();
                if (error) throw error;
                return json(200, { plan: data });
            }
            const { data: plan, error } = await sb.from("event_plans").insert(row).select().single();
            if (error) throw error;
            if (b.template !== false) {
                const day = istDayOf(plan.starts_at);
                const tasks = TEMPLATE.map((t, i) => ({ plan_id: plan.id, title: t.title, kind: t.kind, owner: "Marketing", due_date: day ? istAddDays(day, t.days) : null, sort: i }));
                const { error: e2 } = await sb.from("event_deliverables").insert(tasks);
                if (e2) throw e2;
            }
            return json(200, { plan });
        }

        if (b.action === "add_task") {
            const title = clean(b.title, 200);
            if (!b.plan_id || !title) return json(400, { error: "Task needs a title" });
            const { count } = await sb.from("event_deliverables").select("id", { count: "exact", head: true }).eq("plan_id", b.plan_id);
            const { data, error } = await sb.from("event_deliverables").insert({
                plan_id: b.plan_id, title, kind: KINDS.includes(b.kind) ? b.kind : "other",
                owner: clean(b.owner, 80), due_date: b.due_date || null, sort: count || 0,
            }).select().single();
            if (error) throw error;
            return json(200, { task: data });
        }

        if (b.action === "update_task") {
            if (!b.id) return json(400, { error: "id required" });
            const up = {};
            if (b.status === "done" || b.status === "open") { up.status = b.status; up.done_at = b.status === "done" ? new Date().toISOString() : null; }
            if (b.title !== undefined) up.title = clean(b.title, 200);
            if (b.owner !== undefined) up.owner = clean(b.owner, 80);
            if (b.due_date !== undefined) { up.due_date = b.due_date || null; up.reminded_on = null; }
            if (b.kind !== undefined && KINDS.includes(b.kind)) up.kind = b.kind;
            if (b.notes !== undefined) up.notes = clean(b.notes, 1000);
            const { data, error } = await sb.from("event_deliverables").update(up).eq("id", b.id).select().single();
            if (error) throw error;
            return json(200, { task: data });
        }

        if (b.action === "delete_task") {
            const { error } = await sb.from("event_deliverables").delete().eq("id", b.id);
            if (error) throw error;
            return json(200, { ok: true });
        }

        if (b.action === "send_brief") {
            const ops = await loadOps(sb);
            const plan = ops.plans.find((p) => p.id === b.id);
            if (!plan) return json(404, { error: "Event not found" });
            // Build the brief as if today were the day before this event.
            const day = istDayOf(plan.starts_at);
            if (!day) return json(400, { error: "Set the event date first" });
            const [brief] = dayBeforeBriefs({ ...ops, plans: [{ ...plan, status: "planned", day_before_sent_at: null }] }, istAddDays(day, -1));
            await sendTeamEmail(brief.subject.replace(/^🗓 Tomorrow:/, "🗓 Event brief:"), brief.html);
            return json(200, { ok: true, to: MARKETING_EMAIL });
        }

        return json(400, { error: "Unknown action" });
    } catch (e) {
        console.error("[ADMIN_EVENT_PLANS]", e.message);
        return json(500, { error: e.message });
    }
};
