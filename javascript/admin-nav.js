// Any browser signed in to an admin page is ours: switch it to staff mode
// (see meta-pixel.js) so its shop visits, carts and test orders stay out of
// Meta and GA ecommerce reports. Undo on a device with ?staff=off on any page.
(function () {
    try {
        var mark = function () {
            if (sessionStorage.getItem("rc_admin_token") && !/(^|;)\s*trc_staff=1/.test(document.cookie)) {
                document.cookie = "trc_staff=1; path=/; max-age=63072000; SameSite=Lax";
            }
        };
        mark();
        setInterval(mark, 5000); // also catches signing in on this page
    } catch (e) {}
})();

// Shared admin navigation. Add to any admin page with:
//   <script src="/javascript/admin-nav.js" defer></script>
// To add a new admin page, add it to ADMIN_PAGES below — the top bar
// and the /admin menu both read from this list.
(function () {
    var ADMIN_PAGES = [
        { group: "Sales",     href: "/admin/orders",          label: "Orders",          desc: "Website orders, shipping via Delhivery" },
        { group: "Sales",     href: "/admin/discounts",       label: "Discounts",       desc: "Discount codes" },
        { group: "Sales",     href: "/admin/wholesale-order", label: "Wholesale order", desc: "Create a B2B / wholesale order" },
        { group: "Sales",     href: "/admin/creator-order",   label: "Creator gift",    desc: "Send a ₹0 order to a creator" },
        { group: "Sales",     href: "/admin/inventory",       label: "Inventory",       desc: "Stock, speed and runway by product and colour" },
        { group: "Sales",     href: "/admin/reorder",         label: "Reorder planner", desc: "When to order each colour, how many, and the cash it needs" },
        { group: "Sales",     href: "/admin/stock-log",       label: "Stock log",       desc: "Every stock change with a reason, and where every unit went" },
        { group: "Finance",   href: "/admin/receivables",     label: "Money owed",      desc: "Unpaid studio orders, reminders and payments" },
        { group: "Finance",   href: "/admin/cash",            label: "Cash runway",     desc: "Bank balance for the next 6 months" },
        { group: "Finance",   href: "/admin/analytics",       label: "Analytics",       desc: "How the week went" },
        { group: "Events",    href: "/admin/events",          label: "Events",          desc: "Events, bookings and leads" },
        { group: "Events",    href: "/admin/event-plans",     label: "Event plans",     desc: "Upcoming events, checklists and team emails" },
        { group: "Events",    href: "/admin/event-order",     label: "Event stock",     desc: "Inventory sent out for events" },
        { group: "Marketing", href: "/admin/waitlist",        label: "Launch waitlist", desc: "Notify-me sign-ups by product and colour" },
        { group: "Marketing", href: "/admin/customers",       label: "Customers",       desc: "Repeat purchase rate and lifetime value" },
        { group: "Marketing", href: "/admin/newsletter",      label: "Newsletter",      desc: "Subscribers and sends" },
        { group: "Marketing", href: "/admin/creators",        label: "Creators",        desc: "Ambassador pipeline" },
        { group: "Marketing", href: "/admin/outreach",        label: "Outreach",        desc: "Outreach hub" },
        { group: "Marketing", href: "/admin/roi-simulator",   label: "ROI simulator",   desc: "Channel ROI simulator" },
        { group: "Company",   href: "/admin/compliance",      label: "Compliance",      desc: "IORO Movement filings tracker" },
        { group: "Company",   href: "/admin/agents",          label: "Agents",          desc: "Agent dashboard" },
        { group: "Company",   href: "/admin/team",            label: "Team & logins",   desc: "Add people, give them a role, see who did what" },
    ];
    // Which pages each login can open (the functions behind them check the same roles).
    //   staff     → the shared STAFF_PASSWORD login ("<expires>.staff.<sig>"), kept for now
    //   ops       → Fulfilment / Ops team logins: orders, shipping, stock, events
    //   marketing → Marketing team logins: events, event plans, newsletter, outreach
    var ROLE_PAGES = {
        staff: ["/admin/orders", "/admin/wholesale-order", "/admin/creator-order", "/admin/inventory", "/admin/stock-log", "/admin/events", "/admin/event-plans", "/admin/event-order", "/admin/newsletter", "/admin/outreach"],
        ops: ["/admin/orders", "/admin/wholesale-order", "/admin/creator-order", "/admin/inventory", "/admin/stock-log", "/admin/events", "/admin/event-plans", "/admin/event-order"],
        marketing: ["/admin/events", "/admin/event-plans", "/admin/newsletter", "/admin/outreach"],
    };
    var ROLE_LABEL = { owner: "Owner", staff: "Staff", ops: "Fulfilment / Ops", marketing: "Marketing" };
    var STAFF_PAGES = ROLE_PAGES.staff;
    var role = null, userName = "";
    try {
        var tok = sessionStorage.getItem("rc_admin_token") || "";
        var parts = tok.split(".");
        if (tok && Date.now() < parseInt(parts[0], 10)) {
            role = parts.length === 2 ? "owner" : parts[1];
            if (parts.length === 5) { try { userName = decodeURIComponent(escape(atob(parts[3].replace(/-/g, "+").replace(/_/g, "/")))); } catch (e) {} }
        }
    } catch (e) {}
    var isStaff = !!role && role !== "owner";
    if (isStaff) ADMIN_PAGES = ADMIN_PAGES.filter(function (p) { return (ROLE_PAGES[role] || []).indexOf(p.href) !== -1; });
    window.RC_ADMIN_PAGES = ADMIN_PAGES;
    window.RC_ROLE_PAGES = ROLE_PAGES;
    window.RC_ROLE_LABEL = ROLE_LABEL;
    window.RC_STAFF_PAGES = STAFF_PAGES;
    window.RC_IS_STAFF = isStaff;
    window.RC_ROLE = role;
    window.RC_USER_NAME = userName;

    var path = location.pathname.replace(/\.html$/, "").replace(/\/+$/, "") || "/";

    var css = "" +
        "#rc-admin-nav{position:sticky;top:0;z-index:10000;background:#1a1714;color:#f5f2ee;" +
        "font:13px -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;display:flex;align-items:center;" +
        "gap:4px;height:40px;padding:0 16px;overflow-x:auto;white-space:nowrap;scrollbar-width:none;}" +
        "#rc-admin-nav::-webkit-scrollbar{display:none;}" +
        "#rc-admin-nav a{color:#bfb6ad;text-decoration:none;padding:5px 10px;border-radius:6px;flex:none;}" +
        "#rc-admin-nav a:hover{color:#fff;background:rgba(255,255,255,.08);}" +
        "#rc-admin-nav a.on{color:#1a1714;background:#f5f2ee;}" +
        "#rc-admin-nav .rc-home{font-size:10px;letter-spacing:.14em;text-transform:uppercase;color:#f5f2ee;margin-right:8px;}" +
        "#rc-admin-nav .rc-sep{width:1px;height:16px;background:#4a423d;margin:0 6px;flex:none;}" +
        "#rc-admin-nav .rc-who{margin-left:auto;color:#8a8079;font-size:12px;padding:0 8px;flex:none;}" +
        "#rc-admin-nav .rc-site{margin-left:auto;}" +
        "#rc-admin-nav .rc-who + .rc-site{margin-left:0;}";

    function build() {
        if (document.getElementById("rc-admin-nav")) return;
        var style = document.createElement("style");
        style.textContent = css;
        document.head.appendChild(style);

        var nav = document.createElement("nav");
        nav.id = "rc-admin-nav";
        nav.setAttribute("aria-label", "Admin");

        var home = document.createElement("a");
        home.href = "/admin";
        home.className = "rc-home" + (path === "/admin" ? " on" : "");
        home.textContent = "The Ritual Co. Admin";
        nav.appendChild(home);

        var lastGroup = null;
        ADMIN_PAGES.forEach(function (p) {
            if (lastGroup && p.group !== lastGroup) {
                var sep = document.createElement("span");
                sep.className = "rc-sep";
                nav.appendChild(sep);
            }
            lastGroup = p.group;
            var a = document.createElement("a");
            a.href = p.href;
            a.textContent = p.label;
            a.title = p.desc;
            if (path === p.href) { a.className = "on"; a.setAttribute("aria-current", "page"); }
            nav.appendChild(a);
        });

        if (role) {
            var who = document.createElement("span");
            who.className = "rc-who";
            who.textContent = (userName ? userName + " · " : "") + ROLE_LABEL[role];
            nav.appendChild(who);
        }

        var site = document.createElement("a");
        site.href = "/";
        site.className = "rc-site";
        site.textContent = "View site ↗";
        nav.appendChild(site);

        document.body.insertBefore(nav, document.body.firstChild);
        var on = nav.querySelector("a.on");
        if (on && on.scrollIntoView) on.scrollIntoView({ block: "nearest", inline: "center" });
    }

    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", build);
    else build();
})();
