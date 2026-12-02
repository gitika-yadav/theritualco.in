// Meta event match quality: Lead / CompleteRegistration go through the
// Conversions API with hashed contact details, and Lead only fires on a real
// action (not on every visit to the login page).
// Run: node tests/meta/emq.test.js
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const crypto = require("crypto");

const root = path.join(__dirname, "..", "..");
const sha = (v) => crypto.createHash("sha256").update(v).digest("hex");
let n = 0;
async function check(name, fn) { await fn(); n++; console.log("ok -", name); }

process.env.META_CAPI_TOKEN = "test-token";
let sent = [];
global.fetch = async (url, opts) => { sent.push(JSON.parse(opts.body)); return { ok: true, json: async () => ({ events_received: 1 }) }; };
const { handler } = require(path.join(root, "netlify/functions/meta-event.js"));
const headers = { host: "theritualco.in", "x-nf-client-connection-ip": "2401:4900::1", "user-agent": "Mozilla/5.0" };
const post = (body) => handler({ httpMethod: "POST", headers, body: JSON.stringify(body) });

(async () => {
    await check("Lead is accepted and keeps only hashed user data", async () => {
        sent = [];
        const res = await post({
            event: "Lead", event_id: "Lead_abc", params: { content_name: "Pilates & Brunch", content_category: "event" },
            user: { ph: sha("919876543210"), fn: sha("asha"), em: "not-a-hash@x.com", external_id: sha("v1") },
            fbp: "fb.1.1.1", source_url: "https://theritualco.in/events/brunch",
        });
        assert.strictEqual(res.statusCode, 204);
        const ev = sent[0].data[0];
        assert.strictEqual(ev.event_name, "Lead");
        assert.strictEqual(ev.event_id, "Lead_abc");
        assert.deepStrictEqual(ev.user_data.ph, [sha("919876543210")]);
        assert.deepStrictEqual(ev.user_data.fn, [sha("asha")]);
        assert.strictEqual(ev.user_data.em, undefined, "plain email must be dropped");
        assert.strictEqual(ev.user_data.client_ip_address, "2401:4900::1");
        assert.strictEqual(ev.custom_data.content_category, "event");
        assert.strictEqual(ev.custom_data.content_type, undefined, "no product fields on a Lead");
    });

    await check("CompleteRegistration is accepted with its value", async () => {
        sent = [];
        await post({ event: "CompleteRegistration", event_id: "evt_pay_1", params: { value: 1999, num_items: 2, content_ids: ["event-brunch"] }, user: { em: sha("a@b.com") } });
        const ev = sent[0].data[0];
        assert.strictEqual(ev.event_name, "CompleteRegistration");
        assert.strictEqual(ev.custom_data.value, 1999);
        assert.deepStrictEqual(ev.user_data.em, [sha("a@b.com")]);
    });

    await check("AddToCart still sends product ids as before", async () => {
        sent = [];
        await post({ event: "AddToCart", event_id: "AddToCart_1", params: { value: 3499, content_ids: ["ankle-weights"] } });
        const c = sent[0].data[0].custom_data;
        assert.deepStrictEqual([c.content_ids, c.content_type], [["ankle-weights-2lb"], "product_group"]);
    });

    await check("other events are still refused", async () => {
        sent = [];
        const res = await post({ event: "Purchase", event_id: "x" });
        assert.strictEqual(res.statusCode, 400);
        assert.strictEqual(sent.length, 0);
    });

    await check("login page no longer fires Lead on page load", async () => {
        const html = fs.readFileSync(path.join(root, "account/login.html"), "utf8");
        assert.ok(!/fbq\(\s*'track'\s*,\s*'Lead'\s*\)/.test(html));
        assert.ok(/setMetaUser\(\{ email, name \}\)[\s\S]{0,200}trackMeta\("Lead"/.test(html), "Lead after sign-up with hashed email");
    });

    await check("event page sends hashed contact details before Lead and CompleteRegistration", async () => {
        const html = fs.readFileSync(path.join(root, "events/event.html"), "utf8");
        assert.ok(/setMetaUser\(\{ phone: phone[\s\S]{0,200}trackMeta\("Lead"/.test(html));
        assert.ok(/setMetaUser\(\{ email: email, phone: BOOKER\.phone[\s\S]{0,300}trackMeta\("CompleteRegistration"/.test(html));
    });

    await check("browser sends Lead and CompleteRegistration to the server too", async () => {
        const js = fs.readFileSync(path.join(root, "javascript/meta-pixel.js"), "utf8");
        assert.ok(/SERVER_EVENTS = \{ AddToCart: 1, InitiateCheckout: 1, Lead: 1, CompleteRegistration: 1 \}/.test(js));
    });

    console.log(`\n${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
