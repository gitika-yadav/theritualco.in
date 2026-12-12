// javascript/admin-shell.js
// Shared sign-in, API calls and formatting for the planning admin pages.
// A page includes this, then calls RC.boot({ title, onReady }) and uses RC.api(...).
(function () {
    const RC = {};
    RC.token = null;
    RC.esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    RC.inr = n => n == null || isNaN(n) ? "—" : (n < 0 ? "−₹" : "₹") + Math.abs(Math.round(n)).toLocaleString("en-IN");
    RC.lakh = n => n == null || isNaN(n) ? "—" : Math.abs(n) >= 100000 ? (n < 0 ? "−" : "") + "₹" + (Math.abs(n) / 100000).toFixed(2).replace(/\.?0+$/, "") + " L" : RC.inr(n);
    RC.num = n => n == null || isNaN(n) ? "—" : Number(n).toLocaleString("en-IN");
    RC.today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    RC.nice = ymd => ymd ? new Date(String(ymd).slice(0, 10) + "T12:00:00+05:30").toLocaleDateString("en-IN", { day: "numeric", month: "short" }) : "—";
    RC.niceY = ymd => ymd ? new Date(String(ymd).slice(0, 10) + "T12:00:00+05:30").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—";
    RC.when = iso => iso ? new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "—";
    RC.addDays = (ymd, n) => { const d = new Date(ymd + "T12:00:00+05:30"); d.setDate(d.getDate() + Math.round(n)); return d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }); };
    RC.daysBetween = (a, b) => Math.round((new Date(b + "T12:00:00+05:30") - new Date(a + "T12:00:00+05:30")) / 864e5);
    RC.COLOUR = { Black: { name: "Onyx Black", hex: "#1f1f1f" }, Cream: { name: "Vanilla Cream", hex: "#efe6d6" }, Pink: { name: "Strawberry Milk", hex: "#f6c2d2" }, Coffee: { name: "Oat Latte", hex: "#8b7360" }, Any: { name: "No colour picked", hex: "#d8d2ca" } };

    RC.api = async function (path, opts) {
        opts = opts || {};
        const res = await fetch("/.netlify/functions/" + path, {
            method: opts.body ? "POST" : "GET",
            headers: Object.assign({ "x-admin-token": RC.token }, opts.body ? { "Content-Type": "application/json" } : {}),
            body: opts.body ? JSON.stringify(opts.body) : undefined,
        });
        if (res.status === 401) {
            if (RC.isStaff()) throw new Error("Your login can't open this. Ask Gitika if you need it.");
            sessionStorage.removeItem("rc_admin_token"); location.reload(); throw new Error("Signed out");
        }
        const d = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(d.error || ("Error " + res.status));
        return d;
    };
    // Any login that isn't the owner (shared staff password, or a team login: ops / marketing).
    RC.role = () => { const p = (RC.token || "").split("."); return RC.token ? (p.length === 2 ? "owner" : p[1]) : null; };
    RC.isStaff = () => !!RC.token && RC.role() !== "owner";

    RC.toast = function (msg) {
        let t = document.getElementById("toast");
        if (!t) { t = document.createElement("div"); t.id = "toast"; document.body.appendChild(t); }
        t.textContent = msg; t.classList.add("on");
        clearTimeout(RC._tt); RC._tt = setTimeout(() => t.classList.remove("on"), 2600);
    };
    RC.drawer = function (html) {
        if (!document.getElementById("drawer")) {
            document.body.insertAdjacentHTML("beforeend", '<div id="shade"></div><aside id="drawer"></aside>');
            document.getElementById("shade").onclick = RC.closeDrawer;
            document.addEventListener("keydown", e => { if (e.key === "Escape") RC.closeDrawer(); });
        }
        document.getElementById("drawer").innerHTML = html;
        document.body.classList.add("open");
    };
    RC.closeDrawer = () => document.body.classList.remove("open");

    // WhatsApp link for an Indian number
    RC.wa = function (phone, text) {
        let p = String(phone || "").replace(/\D/g, "");
        if (p.length === 10) p = "91" + p;
        return p.length >= 11 ? `https://wa.me/${p}?text=${encodeURIComponent(text)}` : null;
    };

    RC.boot = function (cfg) {
        document.body.insertAdjacentHTML("afterbegin", `
            <div id="lock"><div class="lock-card">
                <div class="lock-wordmark">The Ritual Co.</div>
                <div class="lock-title">${RC.esc(cfg.title)}</div>
                <input class="lock-input" type="password" id="lock-pass" placeholder="Admin password"/>
                <button class="lock-btn" id="lock-go">Enter</button>
                <div class="lock-err" id="lock-err">Incorrect password</div>
            </div></div>`);
        const start = () => {
            document.getElementById("lock").style.display = "none";
            document.getElementById("app").style.display = "block";
            cfg.onReady();
        };
        const unlock = async () => {
            const pass = document.getElementById("lock-pass").value; if (!pass) return;
            const res = await fetch("/.netlify/functions/admin-auth", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: pass }) });
            if (!res.ok) { document.getElementById("lock-err").style.display = "block"; return; }
            RC.token = (await res.json()).token; sessionStorage.setItem("rc_admin_token", RC.token); start();
        };
        document.getElementById("lock-go").onclick = unlock;
        document.getElementById("lock-pass").addEventListener("keydown", e => { if (e.key === "Enter") unlock(); });
        const s = sessionStorage.getItem("rc_admin_token");
        if (s && Date.now() < parseInt(s.split(".")[0], 10)) { RC.token = s; start(); }
    };
    window.RC = RC;
})();
