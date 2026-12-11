// javascript/festive.js
// Seasonal touches, switched by date (India time). Loaded by navbar.js on every page.
//   Christmas:  until 25 Dec 2026
//   New Year:   26 Dec 2026 – 10 Jan 2027
//   After that: nothing (the file does nothing until the dates are moved).
// Preview any season on any day: ?festive=christmas | newyear | off (remembered for the tab).
(function () {
    if (window.__rcFestive) return;
    window.__rcFestive = true;

    var SEASONS = {
        christmas: {
            from: "2026-12-12", to: "2026-12-25",
            bar: "Gifting a ritual this Christmas? Tick <b>This is a gift</b> at checkout and we’ll gift-wrap it with your note.",
            barLink: { href: "/products/bundles", text: "Shop the kits" },
            heroEyebrow: "The Christmas Edit",
            heroSub: "Gifts for the ones who move, in colours that match their home.",
            badge: "Gift-ready",
            giftTitle: "Gifting this Christmas?",
            giftSub: "We’ll gift-wrap it and send your note along.",
            giftPlaceholder: "Gift message (optional), e.g. Merry Christmas, Riya! Here’s to a new ritual. Love, Ananya",
        },
        newyear: {
            from: "2026-12-26", to: "2027-01-10",
            bar: "<b>New Year, New Rituals.</b> Start 2027 on the mat. Free shipping across India.",
            barLink: { href: "/products/bundles", text: "Find your kit" },
            heroEyebrow: "New Year, New Rituals",
            heroSub: "Start 2027 with a practice you look forward to. Pilates and yoga essentials in colours that match your home.",
            badge: "Start your 2027 ritual",
            giftTitle: "Sending a New Year gift?",
            giftSub: "We’ll gift-wrap it and send your note along.",
            giftPlaceholder: "Gift message (optional), e.g. Happy New Year, Riya! Here’s to your 2027 ritual. Love, Ananya",
        },
    };

    function today() {
        return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    }
    function pick() {
        try {
            var m = /[?&]festive=(christmas|newyear|off)\b/.exec(location.search);
            if (m) sessionStorage.setItem("rc_festive", m[1]);
            var forced = sessionStorage.getItem("rc_festive");
            if (forced) return forced === "off" ? null : forced;
        } catch (e) {}
        var d = today();
        for (var k in SEASONS) if (d >= SEASONS[k].from && d <= SEASONS[k].to) return k;
        return null;
    }

    var key = pick();
    if (!key) return;
    var S = SEASONS[key];
    window.RC_FESTIVE = key;

    var css = document.createElement("link");
    css.rel = "stylesheet"; css.href = "/css/festive.css?v=2";
    document.head.appendChild(css);
    document.documentElement.classList.add("festive-" + key);

    // ── Announcement bar (dismissible for the rest of the visit) ──
    var hidden = false;
    try { hidden = sessionStorage.getItem("rc_festive_bar_" + key) === "x"; } catch (e) {}
    var isCheckout = /^\/checkout/.test(location.pathname);
    // Homepage already has a trust bar under the navbar: make that one festive instead.
    var v2bar = document.querySelector(".v2-bar .v2-bar__inner");
    if (v2bar) {
        v2bar.parentNode.classList.add("rc-fest-v2bar");
        var msg = document.createElement("span");
        msg.className = "rc-fest-msg";
        msg.innerHTML = "<i aria-hidden=\"true\">✦</i>" + (key === "newyear" ? "<b>New Year, New Rituals</b>" : "<b>The Christmas Edit</b> · gift-wrapped on request");
        v2bar.insertBefore(msg, v2bar.firstChild);
        var extra = v2bar.querySelectorAll(".v2-bar__more");
        if (extra.length) extra[extra.length - 1].remove();   // keep the bar to one line
    }
    if (!v2bar && !hidden && !isCheckout && !document.getElementById("rc-fest-bar")) {
        var bar = document.createElement("div");
        bar.id = "rc-fest-bar";
        bar.setAttribute("role", "region");
        bar.setAttribute("aria-label", "Seasonal message");
        bar.innerHTML = '<span class="rc-fest-spark" aria-hidden="true">✦</span>' +
            '<span class="rc-fest-text">' + S.bar + '</span>' +
            (S.barLink ? ' <a class="rc-fest-link" href="' + S.barLink.href + '">' + S.barLink.text + ' →</a>' : "") +
            '<button type="button" class="rc-fest-x" aria-label="Close">×</button>';
        document.body.insertBefore(bar, document.body.firstChild);
        document.documentElement.classList.add("has-fest-bar");
        bar.querySelector(".rc-fest-x").addEventListener("click", function () {
            bar.remove();
            document.documentElement.classList.remove("has-fest-bar");
            try { sessionStorage.setItem("rc_festive_bar_" + key, "x"); } catch (e) {}
        });
    }

    var KIT_RE = /\/products\/(pilates-(starter|sculpt|complete)|yoga-(essentials|studio))-kit\/?$/;

    function decorate() {
        // ── Homepage hero ──
        var title = document.querySelector(".v2-hero__title");
        if (title && !document.querySelector(".rc-fest-eyebrow")) {
            var eb = document.createElement("p");
            eb.className = "rc-fest-eyebrow";
            eb.innerHTML = '<span aria-hidden="true">✦</span> ' + S.heroEyebrow;
            title.parentNode.insertBefore(eb, title);
            var sub = document.querySelector(".v2-hero__sub");
            if (sub && S.heroSub) sub.textContent = S.heroSub;
        }

        // ── Kit pages: badge above the title ──
        if (KIT_RE.test(location.pathname)) {
            var h1 = document.querySelector(".product__title");
            if (h1 && !document.querySelector(".rc-fest-kitbadge")) {
                var b = document.createElement("span");
                b.className = "rc-fest-kitbadge";
                b.textContent = S.badge;
                h1.parentNode.insertBefore(b, h1);
            }
        }

        // ── Kit cards anywhere (shop, yoga, pilates, kits pages) ──
        document.querySelectorAll("a[href]").forEach(function (a) {
            if (!KIT_RE.test(a.getAttribute("href")) || !a.querySelector("img") || a.querySelector(".rc-fest-badge")) return;
            addBadge(a);
        });
        document.querySelectorAll(".kit-card").forEach(function (card) {
            var btn = card.querySelector("a.kit-card__btn[href]");
            var media = card.querySelector(".kit-card__media");
            if (btn && media && KIT_RE.test(btn.getAttribute("href")) && !media.querySelector(".rc-fest-badge")) addBadge(media);
        });

        // ── Checkout gift box ──
        var gt = document.querySelector("#gift-box .gift-toggle__title");
        if (gt && !gt.dataset.festive) {
            gt.dataset.festive = "1";
            gt.textContent = S.giftTitle;
            var gs = document.querySelector("#gift-box .gift-toggle__sub");
            if (gs) gs.textContent = S.giftSub;
            var gm = document.getElementById("gift-message");
            if (gm && S.giftPlaceholder) gm.placeholder = S.giftPlaceholder;
            document.getElementById("gift-box").classList.add("rc-fest-gift");
        }
    }
    function addBadge(host) {
        var i = document.createElement("i");
        i.className = "rc-fest-badge";
        i.textContent = S.badge;
        if (getComputedStyle(host).position === "static") host.style.position = "relative";
        host.appendChild(i);
    }

    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", decorate);
    else decorate();
    setTimeout(decorate, 1500); // cards some pages render late
})();
