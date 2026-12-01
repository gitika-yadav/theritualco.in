// Admin orders page in headless Chrome (offline, fake functions): the Cancel
// button, the cancel window's notes and the request it sends.
// Run: node --test tests/wallet/admin-cancel-browser.test.js   (needs google-chrome)
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const ROOT = path.join(__dirname, "../..");
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const ORDERS = [
    { id: "o-paid", status: "paid", payment_method: "online", razorpay_payment_id: "pay_ABC", guest_name: "Shrey Anand", guest_email: "s@example.com",
      amount_paise: 579900, created_at: "2026-11-27T10:00:00Z", courier: "Delhivery", tracking_number: "AWB1",
      items: [{ product_id: "yoga-essentials-kit", product_name: "Yoga Essentials Kit", color: "Pink", quantity: 1, is_kit: true }] },
    { id: "o-ship", status: "shipped", payment_method: "cod", guest_name: "Jaya", guest_email: "j@example.com", amount_paise: 109800, created_at: "2026-11-29T10:00:00Z",
      items: [{ product_id: "pilates-ball", product_name: "The Ritual Ball", color: "Cream", quantity: 1 }] },
];
let lastUpdate = null;

function serve() {
    return new Promise((resolve) => {
        const server = http.createServer((req, res) => {
            const url = req.url.split("?")[0];
            const json = (o) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(o)); };
            if (url === "/.netlify/functions/admin-get-orders") return json({ orders: ORDERS });
            if (url === "/.netlify/functions/update-order") {
                let body = ""; req.on("data", c => body += c);
                req.on("end", () => { lastUpdate = JSON.parse(body); json({ success: true, restocked: ["yoga-mat-5mm Pink ×1"], courier_cancelled: ["AWB1"], emailed: true }); });
                return;
            }
            if (url.startsWith("/.netlify/functions/")) return json({});
            const file = path.join(ROOT, url);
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

test("admin orders: cancel an order before shipping", { skip: !fs.existsSync(CHROME) && "no Chrome" }, async () => {
    const server = await serve();
    const base = `http://127.0.0.1:${server.address().port}`;
    const port = 9800 + Math.floor(Math.random() * 150);
    const chrome = spawn(CHROME, ["--headless=new", "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${port}`,
        `--user-data-dir=/tmp/chrome-admin-${port}`, "about:blank"], { stdio: "ignore" });
    try {
        const page = await cdp(port);
        await page.send("Page.enable"); await page.send("Runtime.enable");
        await page.send("Page.navigate", { url: base + "/admin/orders.html" });
        await sleep(600);
        await page.evaluate(`sessionStorage.setItem("rc_admin_token", (Date.now() + 3600e3) + ".x"); true`);
        await page.send("Page.navigate", { url: base + "/admin/orders.html" });
        await waitFor(page, `document.querySelectorAll("#orders-tbody tr").length === 2`);
        const buttons = await page.evaluate(`[...document.querySelectorAll("#orders-tbody tr")].map(r => [...r.querySelectorAll("button")].map(b => b.textContent.trim()))`);
        assert.ok(buttons[0].includes("Cancel"), "to-ship order has Cancel: " + JSON.stringify(buttons));
        assert.ok(!buttons[1].includes("Cancel"), "shipped order has no Cancel");

        await page.evaluate(`[...document.querySelectorAll("#orders-tbody tr")[0].querySelectorAll("button")].find(b => b.textContent.trim() === "Cancel").click(); true`);
        await waitFor(page, `getComputedStyle(document.getElementById("cancel-modal")).display === "flex"`);
        const notes = await page.evaluate(`document.getElementById("cancel-notes").textContent`);
        assert.match(notes, /back on the shelf/);
        assert.match(notes, /Delhivery booking \(AWB AWB1\)/);
        assert.match(notes, /doesn't refund money/);
        assert.match(notes, /pay_ABC/);
        assert.equal(await page.evaluate(`document.getElementById("cancel-notify").checked`), true);

        await page.evaluate(`document.getElementById("cancel-reason").value = "Out of stock"; document.getElementById("cancel-confirm-btn").click(); true`);
        await waitFor(page, `document.getElementById("cancel-status").textContent.includes("Order cancelled")`);
        assert.deepEqual(lastUpdate, { order_id: "o-paid", status: "cancelled", reason: "Out of stock", notify: true });
        const status = await page.evaluate(`document.getElementById("cancel-status").textContent`);
        assert.match(status, /Delhivery booking cancelled/);
        assert.match(status, /Customer emailed/);
        const badge = await page.evaluate(`document.querySelector("#orders-tbody tr .badge").textContent.trim()`);
        assert.equal(badge, "cancelled");
        assert.deepEqual(page.errors, []);
        page.close();
    } finally {
        chrome.kill("SIGKILL");
        server.close();
    }
});
