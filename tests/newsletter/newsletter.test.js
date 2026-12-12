// Newsletter send: recipient parsing and email content.
// Run: node tests/newsletter/newsletter.test.js
const assert = require("assert");
const Module = require("module");
const orig = Module._load;
Module._load = function (r, ...a) { if (r === "googleapis") return { google: {} }; return orig.call(this, r, ...a); };
const path = require("path");
const { parseRecipients, buildEmail } = require(path.join(__dirname, "../../netlify/functions/queue-newsletter.js"))._test;
let n = 0; const ok = (name, fn) => { fn(); n++; console.log("ok - " + name); };

ok("parses 'Name <email>' and bare emails, dedupes, drops junk", () => {
    const r = parseRecipients(["Gitika Yadav <G@Example.com>", "g@example.com", "not an email", "", "a@b.in"]);
    assert.deepStrictEqual(r, [{ name: "Gitika Yadav", email: "g@example.com" }, { name: "", email: "a@b.in" }]);
});
ok("email has headline with first name, escapes input, unsubscribe and current prices", () => {
    const h = buildEmail({ headline: "Hi <b>", body: "One\n\nTwo", show_dumbbells: true, show_yogabelt: true, show_bundle: true, cta_text: "Shop", cta_url: "https://theritualco.in/" }, "Gitika");
    assert.ok(h.includes("Hi &lt;b&gt;, Gitika."));
    assert.ok(h.includes("Unsubscribe") && h.includes("Delhi"));
    assert.ok(h.includes("₹2,499") && h.includes("₹2,999") && h.includes("₹499"));
    assert.ok(!/early bird|first 100/i.test(h));
});
ok("CTA only for https links", () => {
    assert.ok(!buildEmail({ headline: "x", body: "y", cta_text: "Go", cta_url: "javascript:alert(1)" }, "a").includes("javascript:"));
});
console.log(`\n${n} checks passed`);
