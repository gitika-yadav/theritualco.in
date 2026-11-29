// Loads the real checkout.html in headless Chrome (offline) with a signed-in
// customer, a fake coins balance and fake Netlify functions, then checks what
// the page shows and what it sends to create-order.
// Run: node --test tests/wallet/checkout-browser.test.js   (needs google-chrome)
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const ROOT = path.join(__dirname, "../..");
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";

const AUTH_STUB = `
const session = { access_token: "tok-asha", user: { id: "u-asha", email: "asha@example.com", user_metadata: { full_name: "Asha Rao" } } };
const none = { select() { return this; }, eq() { return this; }, single: async () => ({ data: null }), maybeSingle: async () => ({ data: null }) };
export const supabase = { from: () => none, auth: { getSession: async () => ({ data: { session } }), getUser: async () => ({ data: { user: session.user } }), onAuthStateChange() {} } };
export async function getSession() { return session; }
export async function getUser() { return session.user; }
export async function signOut() {}
export async function updateNavAuth() {}
`;

let walletPaise = 4000;
let lastOrder = null;

function serve() {
    return new Promise((resolve) => {
        const server = http.createServer((req, res) => {
            const url = req.url.split("?")[0];
            if (url === "/javascript/auth.js") { res.writeHead(200, { "Content-Type": "text/javascript" }); return res.end(AUTH_STUB); }
            if (url === "/.netlify/functions/get-wallet") {
                res.writeHead(200, { "Content-Type": "application/json" });
                return res.end(JSON.stringify({ available_paise: walletPaise, expiring_soon_paise: 0, expiring_soon_at: null }));
            }
            if (url === "/.netlify/functions/create-order") {
                let body = ""; req.on("data", c => body += c);
                req.on("end", () => {
                    lastOrder = { headers: req.headers, body: JSON.parse(body) };
                    res.writeHead(200, { "Content-Type": "application/json" });
                    res.end(JSON.stringify({ order_id: "ritual_coins_1", amount: 0, payment_method: "wallet", internal_order_ids: "x" }));
                });
                return;
            }
            if (url.startsWith("/.netlify/functions/")) { res.writeHead(200, { "Content-Type": "application/json" }); return res.end("{}"); }
            const file = path.join(ROOT, url === "/" ? "index.html" : url);
            if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
            const type = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" }[path.extname(file)] || "application/octet-stream";
            res.writeHead(200, { "Content-Type": type }); fs.createReadStream(file).pipe(res);
        });
        server.listen(0, "127.0.0.1", () => resolve(server));
    });
}

async function cdp(port) {
    for (let i = 0; i < 50; i++) {
        try {
            const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
            const page = list.find(t => t.type === "page");
            if (page) {
                const ws = new WebSocket(page.webSocketDebuggerUrl);
                await new Promise((ok, bad) => { ws.onopen = ok; ws.onerror = bad; });
                let id = 0; const waiting = new Map();
                const errors = [];
                ws.onmessage = (m) => { const d = JSON.parse(m.data);
                    if (d.method === "Runtime.exceptionThrown") errors.push(d.params.exceptionDetails.exception ? d.params.exceptionDetails.exception.description : d.params.exceptionDetails.text);
                    if (d.method === "Runtime.consoleAPICalled" && d.params.type === "error") errors.push(d.params.args.map(a => a.value || a.description).join(" "));
                    if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); } };
                const send = (method, params = {}) => new Promise(ok => { const n = ++id; waiting.set(n, ok); ws.send(JSON.stringify({ id: n, method, params })); });
                const evaluate = async (expr) => {
                    const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
                    if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
                    return r.result.result.value;
                };
                return { send, evaluate, errors, close: () => ws.close() };
            }
        } catch (e) { /* not up yet */ }
        await new Promise(r => setTimeout(r, 200));
    }
    throw new Error("Chrome did not start");
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function waitFor(page, expr, ms = 8000) {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await page.evaluate(expr)) return; await sleep(100); }
    throw new Error("timed out waiting for " + expr + "\npage errors: " + page.errors.slice(-5).join("\n"));
}

test("checkout page: coins box, totals, COD and the request it sends", { skip: !fs.existsSync(CHROME) && "no Chrome" }, async () => {
    const server = await serve();
    const base = `http://127.0.0.1:${server.address().port}`;
    const port = 9300 + Math.floor(Math.random() * 500);
    const chrome = spawn(CHROME, ["--headless=new", "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${port}`,
        `--user-data-dir=/tmp/chrome-wallet-${port}`, "about:blank"], { stdio: "ignore" });
    try {
        const page = await cdp(port);
        await page.send("Page.enable");
        await page.send("Runtime.enable");
        const open = async () => {
            await page.send("Page.navigate", { url: base + "/cart.html" });
            await sleep(500);
            await page.evaluate(`localStorage.setItem("trc_cart", JSON.stringify({ items: [{ key: "m", id: "yoga-mat-5mm", name: "The Ritual Mat", weight: "5mm", color: "Onyx Black", price: 1000, qty: 1 }] })); window.alert = (m) => { window.__alert = m; }; true`);
            await page.send("Page.navigate", { url: base + "/checkout.html" });
            await waitFor(page, `document.getElementById("wallet-box") && document.getElementById("wallet-box").style.display === "flex"`);
            await page.evaluate(`window.alert = (m) => { window.__alert = m; }; true`);
        };
        const text = (id) => page.evaluate(`document.getElementById(${JSON.stringify(id)}).textContent.trim()`);
        const shown = (id) => page.evaluate(`getComputedStyle(document.getElementById(${JSON.stringify(id)})).display !== "none"`);
        const tick = (on) => page.evaluate(`(() => { const c = document.getElementById("use-wallet"); if (c.checked !== ${on}) c.click(); return true; })()`);
        const pay = (v) => page.evaluate(`(() => { const s = document.getElementById("payment"); s.value = ${JSON.stringify(v)}; s.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);

        // ₹40 of coins
        walletPaise = 4000;
        await open();
        assert.match(await text("wallet-balance"), /₹40 available/);
        assert.equal(await text("total"), "₹1,000");
        assert.match(await text("earn-copy"), /₹20 in coins once this order is delivered/);
        await tick(true);
        assert.equal(await shown("wallet-line"), true);
        assert.equal(await text("wallet-display"), "−₹40");
        assert.equal(await text("total"), "₹960");
        assert.match(await text("earn-copy"), /₹19/);
        await pay("cod");
        assert.equal(await text("total"), "₹1,059");
        await tick(false);
        assert.equal(await text("total"), "₹1,099");

        // coins cover the mat: no COD fee, nothing to pay
        walletPaise = 150000;
        await open();
        await pay("cod");
        await tick(true);
        assert.equal(await text("total"), "₹0");
        assert.equal(await text("wallet-display"), "−₹1,000");
        assert.equal(await shown("cod-line"), false);

        // place it: the request carries the session and no client reference
        await page.evaluate(`(() => {
            const set = (id, v) => { const el = document.getElementById(id); if (el) { el.value = v; el.dispatchEvent(new Event("input", { bubbles: true })); } };
            set("name", "Asha Rao"); set("email", "asha@example.com"); set("phone", "9876543210");
            set("address", "12 Lodhi Road, Block B, near the park"); set("pincode", "110003"); set("city", "Delhi"); set("state", "Delhi");
            window.isPincodeValid = () => true;
            document.getElementById("payBtn").click(); return true; })()`);
        const deadline = Date.now() + 8000;
        while (!lastOrder && Date.now() < deadline) await sleep(100);
        assert.ok(lastOrder, "create-order called; alert was: " + await page.evaluate("window.__alert || ''"));
        assert.equal(lastOrder.headers.authorization, "Bearer tok-asha");
        assert.equal(lastOrder.body.use_wallet, true);
        assert.equal(lastOrder.body.wallet_reference, undefined);
        assert.equal(lastOrder.body.amount, 0);
        page.close();
    } finally {
        chrome.kill("SIGKILL");
        server.close();
    }
});
