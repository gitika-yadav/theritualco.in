// netlify/functions/shared/event-ops.js
// Builds the team emails about events: stock out / back, day-before brief,
// overdue deliverables and the Monday digest. Pure builders + loaders so they
// can be tested without sending anything.

const T = require("./team-email");
const { esc, colourName, fmtWhen, fmtDay, section, table, teamEmailHtml } = T;

const KIND = { pack: "📦 Pack", content: "📸 Content", logistics: "🚚 Logistics", other: "✦ Other" };
const sameName = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();

// ── Stock out / back (sent straight from event-inventory.js) ────────────────
function stockOutEmail(eventName, rows, { date_out, notes } = {}) {
    const total = rows.reduce((a, r) => a + (Number(r.qty_leased) || 0), 0);
    const list = table(rows.map((r) => [`${esc(r.product_name || r.product_id)} · ${esc(colourName(r.color))}`, `×${Number(r.qty_leased) || 0}`]));
    return {
        subject: `📦 Stock out for ${eventName}: ${total} piece${total === 1 ? "" : "s"}`,
        html: teamEmailHtml(`Stock going out: ${eventName}`,
            `${total} piece${total === 1 ? "" : "s"} logged out of the event pool${date_out ? ` on ${esc(fmtDay(date_out))}` : ""}. Please make sure everything comes back and log the return.`,
            section("What went out", list) + (notes ? section("Notes", `<p style="margin:0;font-size:14px;">${esc(notes)}</p>`) : "")),
    };
}

function stockBackEmail(items, { date_returned, return_note } = {}) {
    const byEvent = {};
    items.forEach((it) => { (byEvent[it.event_name] = byEvent[it.event_name] || []).push(it); });
    const names = Object.keys(byEvent);
    let damaged = 0, missing = 0, still = 0;
    const blocks = names.map((name) => {
        const rows = byEvent[name].map((r) => {
            const out = Number(r.qty_leased) || 0, back = Number(r.qty_returned) || 0, dmg = Number(r.qty_damaged) || 0, mis = Number(r.qty_missing) || 0;
            const open = Math.max(0, out - back - dmg - mis);
            damaged += dmg; missing += mis; still += open;
            const bits = [`${back}/${out} back`];
            if (dmg) bits.push(`<b style="color:#a04040">${dmg} damaged</b>`);
            if (mis) bits.push(`<b style="color:#a04040">${mis} missing</b>`);
            if (open) bits.push(`${open} still out`);
            return [`${esc(r.product_name)} · ${esc(colourName(r.color))}`, bits.join(" · ")];
        });
        return section(name, table(rows));
    }).join("");
    const flags = [damaged && `${damaged} damaged`, missing && `${missing} missing`, still && `${still} still out`].filter(Boolean);
    return {
        subject: `↩️ Stock back from ${names.join(", ")}${flags.length ? ` (${flags.join(", ")})` : " (all accounted for)"}`,
        html: teamEmailHtml(`Stock back: ${names.join(", ")}`,
            `Return logged${date_returned ? ` on ${esc(fmtDay(date_returned))}` : ""}.${flags.length ? ` Needs attention: ${flags.join(", ")}.` : " Everything is accounted for."}`,
            blocks + (return_note ? section("Return note", `<p style="margin:0;font-size:14px;">${esc(return_note)}</p>`) : "")),
    };
}

// ── Data for the scheduled emails ───────────────────────────────────────────
async function loadOps(sb) {
    const [plans, dels, stock, events] = await Promise.all([
        sb.from("event_plans").select("*").neq("status", "cancelled").order("starts_at", { ascending: true }),
        sb.from("event_deliverables").select("*").order("sort", { ascending: true }),
        sb.from("event_inventory").select("*").in("status", ["out", "partial"]),
        sb.from("events").select("id, title, starts_at, venue_name, capacity, status").eq("status", "published")
            .gte("starts_at", new Date(Date.now() - 864e5).toISOString()).order("starts_at", { ascending: true }),
    ]);
    for (const r of [plans, dels, stock, events]) if (r.error) throw r.error;
    let bookings = {};
    const ids = (events.data || []).map((e) => e.id);
    if (ids.length) {
        const { data, error } = await sb.from("event_bookings").select("event_id, qty, status").in("event_id", ids).eq("status", "confirmed");
        if (!error) (data || []).forEach((b) => { bookings[b.event_id] = (bookings[b.event_id] || 0) + (Number(b.qty) || 1); });
    }
    return { plans: plans.data || [], deliverables: dels.data || [], stockOut: stock.data || [], events: events.data || [], bookings };
}

function stockFor(ops, name) { return ops.stockOut.filter((s) => sameName(s.event_name, name)); }
function delsFor(ops, planId) { return ops.deliverables.filter((d) => d.plan_id === planId); }

function stockRows(rows) {
    return rows.map((s) => {
        const open = Math.max(0, s.qty_leased - (s.qty_returned || 0) - (s.qty_damaged || 0) - (s.qty_missing || 0));
        return [`${esc(s.product_name)} · ${esc(colourName(s.color))}`, `${open} out`];
    });
}
function delRows(list, today) {
    return list.map((d) => {
        const late = d.status === "open" && d.due_date && d.due_date < today;
        return [`${d.status === "done" ? "✅" : "⬜️"} ${esc(KIND[d.kind] || "")} ${esc(d.title)}${d.owner ? ` <span style="color:#9a8f86">· ${esc(d.owner)}</span>` : ""}`,
            d.due_date ? `<span style="${late ? "color:#a04040;font-weight:600" : ""}">${late ? "late · " : ""}${esc(fmtDay(d.due_date))}</span>` : ""];
    });
}

// Plans happening tomorrow (IST) that haven't had their brief.
function dayBeforeBriefs(ops, today) {
    const tomorrow = T.istAddDays(today, 1);
    return ops.plans.filter((p) => p.status === "planned" && !p.day_before_sent_at && T.istDayOf(p.starts_at) === tomorrow).map((p) => {
        const stock = stockFor(ops, p.name), dels = delsFor(ops, p.id);
        const linked = p.linked_event_id && ops.events.find((e) => e.id === p.linked_event_id);
        const where = [p.venue, p.address].filter(Boolean).map(esc).join(", ");
        const details = table([
            ["When", esc(fmtWhen(p.starts_at))],
            ["Where", where || "—"],
            ["Contact", p.contact_name || p.contact_phone ? esc([p.contact_name, p.contact_phone].filter(Boolean).join(" · ")) : "—"],
            ...(linked ? [["Booked", `${ops.bookings[linked.id] || 0}${linked.capacity ? ` / ${linked.capacity}` : ""} people`]] : []),
        ]);
        const open = dels.filter((d) => d.status === "open").length;
        return {
            plan: p,
            subject: `🗓 Tomorrow: ${p.name} · ${fmtWhen(p.starts_at)}`,
            html: teamEmailHtml(`Tomorrow: ${p.name}`,
                `${open ? `${open} checklist item${open === 1 ? "" : "s"} still open.` : "Checklist is all done."} ${stock.length ? "Stock below is logged out for this event." : "No stock is logged out for this event yet. Log it in Event stock before you leave."}`,
                section("Details", details)
                + section("What to carry (logged out)", table(stockRows(stock)))
                + section("Checklist", table(delRows(dels, today)))
                + (p.notes ? section("Notes", `<p style="margin:0;font-size:14px;white-space:pre-wrap;">${esc(p.notes)}</p>`) : "")),
        };
    });
}

// Open deliverables due today or overdue that haven't been reminded today.
function overdueDeliverables(ops, today) {
    const due = ops.deliverables.filter((d) => d.status === "open" && d.due_date && d.due_date <= today && d.reminded_on !== today);
    if (!due.length) return null;
    const byPlan = {};
    due.forEach((d) => { (byPlan[d.plan_id] = byPlan[d.plan_id] || []).push(d); });
    const blocks = Object.keys(byPlan).map((pid) => {
        const p = ops.plans.find((x) => x.id === pid);
        return section(p ? `${p.name} · ${fmtWhen(p.starts_at)}` : "Event", table(delRows(byPlan[pid], today)));
    }).join("");
    const late = due.filter((d) => d.due_date < today).length;
    return {
        ids: due.map((d) => d.id),
        subject: `⏰ ${due.length} event task${due.length === 1 ? "" : "s"} due${late ? ` (${late} late)` : " today"}`,
        html: teamEmailHtml("Event tasks due", `${due.length} open item${due.length === 1 ? "" : "s"} ${late ? `(${late} past due)` : "due today"}. Tick them off at /admin/event-plans once done.`, blocks),
    };
}

// Monday digest: next 14 days, stock still out, open tasks.
function weeklyDigest(ops, today) {
    const until = T.istAddDays(today, 14);
    const upcomingPlans = ops.plans.filter((p) => p.status === "planned" && p.starts_at && T.istDayOf(p.starts_at) >= today && T.istDayOf(p.starts_at) <= until);
    const linkedIds = new Set(ops.plans.map((p) => p.linked_event_id).filter(Boolean));
    const upcomingEvents = ops.events.filter((e) => !linkedIds.has(e.id) && T.istDayOf(e.starts_at) >= today && T.istDayOf(e.starts_at) <= until);

    const upRows = [
        ...upcomingPlans.map((p) => {
            const dels = delsFor(ops, p.id), open = dels.filter((d) => d.status === "open").length;
            const linked = p.linked_event_id && ops.events.find((e) => e.id === p.linked_event_id);
            return [`<b>${esc(p.name)}</b><br><span style="color:#9a8f86;font-size:13px">${esc(fmtWhen(p.starts_at))}${p.venue ? " · " + esc(p.venue) : ""}${linked ? ` · ${ops.bookings[linked.id] || 0} booked` : ""}</span>`,
                dels.length ? `${dels.length - open}/${dels.length} done` : "no checklist"];
        }),
        ...upcomingEvents.map((e) => [`<b>${esc(e.title)}</b><br><span style="color:#9a8f86;font-size:13px">${esc(fmtWhen(e.starts_at))}${e.venue_name ? " · " + esc(e.venue_name) : ""}</span>`,
            `${ops.bookings[e.id] || 0}${e.capacity ? "/" + e.capacity : ""} booked`]),
    ];

    const byEvent = {};
    ops.stockOut.forEach((s) => { (byEvent[s.event_name] = byEvent[s.event_name] || []).push(s); });
    const outRows = Object.keys(byEvent).map((name) => {
        const rows = byEvent[name];
        const pieces = rows.reduce((a, s) => a + Math.max(0, s.qty_leased - (s.qty_returned || 0) - (s.qty_damaged || 0) - (s.qty_missing || 0)), 0);
        const since = rows.map((s) => s.date_out).sort()[0];
        const days = since ? Math.round((new Date(today + "T12:00:00+05:30") - new Date(since + "T12:00:00+05:30")) / 864e5) : null;
        return [`<b>${esc(name)}</b><br><span style="color:#9a8f86;font-size:13px">${rows.map((s) => `${esc(s.product_name)} · ${esc(colourName(s.color))}`).join(", ")}</span>`,
            `<span style="${days != null && days > 7 ? "color:#a04040;font-weight:600" : ""}">${pieces} pcs · ${days == null ? "" : days + "d"}</span>`];
    });

    const open = ops.deliverables.filter((d) => d.status === "open" && (!d.due_date || d.due_date <= until));
    const openRows = delRows(open.sort((a, b) => String(a.due_date || "9").localeCompare(String(b.due_date || "9"))), today).map((r, i) => {
        const p = ops.plans.find((x) => x.id === open[i].plan_id);
        return [r[0] + (p ? `<br><span style="color:#9a8f86;font-size:13px">${esc(p.name)}</span>` : ""), r[1]];
    });

    return {
        subject: `✦ Events this fortnight: ${upRows.length} coming up · ${Object.keys(byEvent).length ? Object.keys(byEvent).length + " with stock out" : "no stock out"}`,
        html: teamEmailHtml("Events: the next two weeks",
            `Week of ${esc(fmtDay(today))}. Stock out more than 7 days is in red. Please chase those returns.`,
            section("Coming up (14 days)", table(upRows))
            + section("Stock still out at events", table(outRows))
            + section("Open checklist items", table(openRows))),
    };
}

module.exports = { KIND, stockOutEmail, stockBackEmail, loadOps, dayBeforeBriefs, overdueDeliverables, weeklyDigest, sameName };
