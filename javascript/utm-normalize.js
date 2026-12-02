// Runs before Google Analytics loads (plain <script>, placed above gtag.js).
//
// Meta adds its own UTM tags to ad links, and they name the app the click came
// from: utm_source=fb, ig, an, msg, wa, threads… Our own links say
// utm_source=meta. GA then shows one campaign as "meta / paid", "ig / paid",
// "fb / paid" and so on, and the same ad looks like several sources.
//
// Here every paid Meta click becomes utm_source=meta, and the app is kept in
// utm_source_platform (GA: "Session manual source platform"), so nothing is lost.
(function () {
    try {
        var META_APPS = { fb: 1, facebook: 1, ig: 1, instagram: 1, an: 1, msg: 1, messenger: 1, wa: 1, whatsapp: 1, threads: 1 };
        var url = new URL(window.location.href);
        var p = url.searchParams;
        var source = (p.get("utm_source") || "").toLowerCase();
        var medium = (p.get("utm_medium") || "").toLowerCase();
        var paid = /^(paid|cpc|ppc|paid[_-]?social)$/.test(medium);
        if (!paid || !META_APPS[source]) return;
        p.set("utm_source", "meta");
        if (!p.get("utm_source_platform")) p.set("utm_source_platform", source);
        window.history.replaceState(window.history.state, "", url.pathname + "?" + p.toString() + url.hash);
    } catch (e) { /* never block the page */ }
})();
