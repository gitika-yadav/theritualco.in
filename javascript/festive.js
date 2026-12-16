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

    function daysTo(ymd) { return Math.round((new Date(ymd + "T00:00:00+05:30") - new Date(today() + "T00:00:00+05:30")) / 864e5); }
    var count = "";
    if (key === "christmas") {
        var dx = daysTo("2026-12-25");
        count = dx > 1 ? dx + " days to Christmas." : dx === 1 ? "Christmas Eve tomorrow." : "Merry Christmas!";
    } else {
        var dn = daysTo("2027-01-01");
        count = dn > 1 ? dn + " days to 2027." : dn === 1 ? "Last day of 2026." : "Happy 2027!";
    }
    window.RC_FESTIVE = key;

    var css = document.createElement("link");
    css.rel = "stylesheet"; css.href = "/css/festive.css?v=5";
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
        msg.innerHTML = "<i aria-hidden=\"true\">✦</i><b>" + count + "</b> " + (key === "newyear" ? "New Year, New Rituals" : "The Christmas Edit · gift-wrapped on request");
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
            '<span class="rc-fest-text"><b class="rc-fest-count">' + count + '</b> ' + S.bar + '</span>' +
            (S.barLink ? ' <a class="rc-fest-link" href="' + S.barLink.href + '">' + S.barLink.text + ' →</a>' : "") +
            '<button type="button" class="rc-fest-x" aria-label="Close">×</button>';
        document.body.insertBefore(bar, document.body.firstChild);
        document.documentElement.classList.add("has-fest-bar");
        bar.querySelector(".rc-fest-x").addEventListener("click", function () {
            // Scrolled down: take the bar's height off the scroll position too, so what
            // you're reading stays where it is. At the top, the page slides up (CSS transition).
            var h = bar.offsetHeight, y = window.scrollY || 0;
            if (y > h) {
                document.body.style.transition = "none";
                bar.remove();
                document.documentElement.classList.remove("has-fest-bar");
                window.scrollTo(0, y - h);
                requestAnimationFrame(function () { document.body.style.transition = ""; });
            } else {
                bar.remove();
                document.documentElement.classList.remove("has-fest-bar");
            }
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

        // ── Homepage: The Gift Edit, right after the hero ──
        var hero = document.getElementById("v2-hero");
        if (hero && !document.getElementById("rc-gift-edit")) {
            var G = key === "newyear"
                ? { eyebrow: "New Year, New Rituals", title: "Start 2027 with one of these", sub: "Small rituals to begin with, or the whole set." }
                : { eyebrow: "The Christmas Edit", title: "Gifts for the ones who move", sub: "Gift-wrapped with your note. Free shipping across India." };
            var picks = [
                { tier: "Under ₹1,500", name: "The Ritual Socks · The Trio", price: "₹1,499", img: "/images/grip-socks-trio.webp", href: "/products/the-ritual-socks" },
                { tier: "Under ₹1,500", name: "The Ritual Ring", price: "₹1,499", img: "/images/the-ritual-ring-all-colours.webp", href: "/products/the-ritual-ring" },
                { tier: "Under ₹5,000", name: "The Ritual Cuffs", price: "₹3,499", img: "/images/cuffs-black-wrists.webp", href: "/products/the-ritual-cuffs" },
                { tier: "The big gift", name: "Pilates Complete Kit", price: "from ₹12,199", img: "/images/pilates-complete-kit-oat-latte.webp", href: "/products/pilates-complete-kit" },
            ];
            var sec = document.createElement("section");
            sec.id = "rc-gift-edit";
            sec.setAttribute("aria-label", G.title);
            sec.innerHTML = '<div class="rc-ge__head"><p class="rc-ge__eyebrow"><span aria-hidden="true">✦</span> ' + G.eyebrow + '</p>' +
                '<h2 class="rc-ge__title">' + G.title + '</h2><p class="rc-ge__sub">' + G.sub + '</p></div>' +
                '<div class="rc-ge__grid">' + picks.map(function (p) {
                    return '<a class="rc-ge__card" href="' + p.href + '"><span class="rc-ge__img"><img src="' + p.img + '" alt="' + p.name + '" loading="lazy"/></span>' +
                        '<span class="rc-ge__tier">' + p.tier + '</span><span class="rc-ge__name">' + p.name + '</span><span class="rc-ge__price">' + p.price + '</span></a>';
                }).join("") + '</div>' +
                '<p class="rc-ge__more"><a href="/products/bundles">See all kits →</a></p>';
            hero.parentNode.insertBefore(sec, hero.nextSibling);
            sec.addEventListener("click", function (e) {
                var c = e.target.closest(".rc-ge__card");
                try { if (c && typeof gtag === "function") gtag("event", "gift_edit_click", { item: c.querySelector(".rc-ge__name").textContent, season: key }); } catch (er) {}
            });
            sparkle(hero.querySelector(".v2-hero__panel") || hero);
        }

        // ── Product and kit pages: gift line under Add to Cart ──
        var atc = document.getElementById("preorder-btn");
        if (atc && !document.querySelector(".rc-fest-giftline")) {
            var gl = document.createElement("p");
            gl.className = "rc-fest-giftline";
            gl.innerHTML = '<span aria-hidden="true">✦</span> ' + (key === "newyear" ? "Gifting it? " : "A Christmas gift? ") +
                "Tick <b>This is a gift</b> at checkout and we’ll gift-wrap it with your note.";
            atc.parentNode.insertBefore(gl, atc.nextSibling);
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
            addBadge(a.querySelector(".rc-ge__img") || a);   // Gift Edit cards: badge on the photo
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
    // Soft falling snow (Christmas) or twinkling gold specks (New Year) on the hero panel.
    // Small canvas, ~36 particles, pauses when the tab is hidden, off for reduced motion.
    function sparkle(host) {
        try {
            if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
            if (getComputedStyle(host).position === "static") host.style.position = "relative";
            var c = document.createElement("canvas");
            c.className = "rc-fest-canvas"; c.setAttribute("aria-hidden", "true");
            host.appendChild(c);
            var ctx = c.getContext("2d"), dpr = Math.min(window.devicePixelRatio || 1, 2), W = 0, H = 0, P = [];
            var gold = key === "newyear";
            function size() { W = host.clientWidth; H = host.clientHeight; c.width = W * dpr; c.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); }
            function spawn(top) {
                return { x: Math.random() * W, y: top ? -10 : Math.random() * H, r: gold ? 0.8 + Math.random() * 1.6 : 1 + Math.random() * 2.2,
                         vy: gold ? 0.12 + Math.random() * 0.25 : 0.25 + Math.random() * 0.55, vx: (Math.random() - 0.5) * 0.25,
                         a: 0.25 + Math.random() * 0.55, t: Math.random() * 6.28 };
            }
            size(); for (var i = 0; i < 36; i++) P.push(spawn(false));
            window.addEventListener("resize", size);
            var col = gold ? "216,195,160" : "247,242,236";
            (function frame() {
                if (!document.hidden) {
                    ctx.clearRect(0, 0, W, H);
                    for (var j = 0; j < P.length; j++) {
                        var p = P[j]; p.y += p.vy; p.x += p.vx + Math.sin(p.t += 0.01) * 0.15;
                        if (p.y > H + 10) P[j] = spawn(true);
                        var a = gold ? p.a * (0.55 + 0.45 * Math.sin(p.t * 3)) : p.a;
                        ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 6.283); ctx.fillStyle = "rgba(" + col + "," + a.toFixed(2) + ")"; ctx.fill();
                    }
                }
                requestAnimationFrame(frame);
            })();
        } catch (e) {}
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
