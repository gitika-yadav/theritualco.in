// javascript/cart.js
// Guard against double-loading
if (typeof Cart === "undefined") {

    window.Cart = (() => {
        const KEY = "trc_cart";
        const AVAIL_CACHE_KEY = "ritual_availability_cache";

        function get() {
            try { return JSON.parse(localStorage.getItem(KEY)) || { items: [] }; }
            catch { return { items: [] }; }
        }

        function save(cart) {
            localStorage.setItem(KEY, JSON.stringify(cart));
            window.dispatchEvent(new CustomEvent("cart:updated", { detail: cart }));
        }

        // ── Google Analytics (GA4) ecommerce events ──
        // Sent from here so every Add to Cart / remove on any page is tracked
        // the same way, with the real price and variant.
        // One name and id per product, matching the server-side purchase
        // (netlify/functions/shared/ga4-items.js — a test keeps the two in sync).
        const GA_ITEMS = {
            "capsule-dumbbell":    ["capsule-dumbbell", "Capsule Dumbbells"],
            "capsule-1kg":         ["capsule-dumbbell", "Capsule Dumbbells", "1 KG"],
            "capsule-2kg":         ["capsule-dumbbell", "Capsule Dumbbells", "2 KG"],
            "ankle-weights-2lb":   ["ankle-weights-2lb", "The Ritual Cuffs"],
            "yoga-mat-5mm":        ["yoga-mat-5mm", "The Ritual Mat"],
            "pilates-ball":        ["pilates-ball", "The Ritual Ball"],
            "pilates-ring":        ["pilates-ring", "The Ritual Ring"],
            "yoga-block":          ["yoga-block", "The Ritual Block"],
            "yoga-belt":           ["yoga-belt", "The Ritual Belt"],
            "grip-socks":          ["grip-socks", "The Ritual Grip Socks"],
            "grip-socks-trio":     ["grip-socks-trio", "The Ritual Socks — The Trio"],
            "pilates-starter-kit": ["pilates-starter-kit", "Pilates Starter Kit"],
            "pilates-sculpt-kit":  ["pilates-sculpt-kit", "Pilates Sculpt Kit"],
            "pilates-complete-kit":["pilates-complete-kit", "Pilates Complete Kit"],
            "yoga-essentials-kit": ["yoga-essentials-kit", "Yoga Essentials Kit"],
            "yoga-studio-kit":     ["yoga-studio-kit", "Yoga Studio Kit"],
        };
        const GA_KITS = ["pilates-starter-kit", "pilates-sculpt-kit", "pilates-complete-kit", "yoga-essentials-kit", "yoga-studio-kit"];
        const GA_COLOUR = { black: "Onyx Black", cream: "Vanilla Cream", pink: "Strawberry Milk", coffee: "Oat Latte" };
        function gaItem(i, qty) {
            const known = GA_ITEMS[i.id];
            const colour = String(i.color || "").trim();
            const variant = [GA_COLOUR[colour.toLowerCase()] || colour, i.weight || (known && known[2])].filter(Boolean).join(" / ");
            return {
                item_id: known ? known[0] : i.id,
                item_name: known ? known[1] : String(i.name || i.id || "").replace(/\s*\(Pre-order[^)]*\)/i, ""),
                item_variant: variant || undefined,
                item_category: GA_KITS.includes(i.id) ? "Kit" : undefined,
                price: Number(i.price) || 0,
                quantity: qty != null ? qty : (i.qty || 1)
            };
        }
        function gaEvent(name, items, value) {
            try {
                if (typeof window.gtag !== 'function' || !items.length) return;
                window.gtag('event', name, { currency: 'INR', value: value, items: items });
            } catch (e) { /* tracking must never break the cart */ }
        }
        function trackViewCart() {
            const c = get();
            gaEvent('view_cart', c.items.map(i => gaItem(i)), total());
        }

        function itemKey(id, weight, color) {
            return `${id}__${weight}__${color}`;
        }

function norm(key) {
            return String(key || "").toLowerCase().trim().replace(/\s+/g, "");
        }

        // Map cart product ID to inventory product ID (mirrors shared/product-map.js)
        function resolveInventoryId(id, weight) {
            if (id === "capsule-dumbbell") {
                const w = (weight || "").toLowerCase();
                return w.indexOf("2") === 0 ? "capsule-2kg" : "capsule-1kg";
            }
            // Pilates kits with the 2 kg dumbbell option have their own availability entry.
            if (/^pilates-.*-kit$/.test(id) && String(weight || "").toLowerCase().indexOf("2") === 0) return id + "-2kg";
            return id;
        }

        // Read cached availability from sessionStorage (written by product-availability.js)
        function getCachedAvailability() {
            try {
                const raw = sessionStorage.getItem(AVAIL_CACHE_KEY);
                if (!raw) return null;
                const parsed = JSON.parse(raw);
                if (Date.now() - parsed.savedAt > 60 * 1000) return null;
                return parsed.data || null;
            } catch { return null; }
        }

        // TOTAL stock available for an item (ignores cart). Infinity = unknown/no row.
        // Pre-order items can be added while out of stock (mirror of
        // `preorder: true` in netlify/functions/shared/product-map.js).
        const PREORDER_IDS = []; // nothing is on pre-order now

        function getAvailable(id, weight, color) {
            const avail = getCachedAvailability();
            if (!avail) return Infinity;

            const invId = resolveInventoryId(id, weight);
            if (PREORDER_IDS.includes(invId)) return Infinity;
            const rec = avail[invId];
            if (!rec) return Infinity;

            const colorKey = norm(color);
            const colorRec = colorKey && rec.colors ? rec.colors[colorKey] : null;
            if (colorRec) return Number(colorRec.stock) || 0;
            return rec.in_stock ? Infinity : 0;
        }

        // Quantity of this exact item already in the cart
        function getInCartQty(id, weight, color) {
            const cart = get();
            const key = itemKey(id, weight, color);
            const inCart = cart.items.find(i => i.key === key);
            return inCart ? inCart.qty : 0;
        }

        // Remaining units still addable = total stock - cart qty
        function getRemaining(id, weight, color) {
            const available = getAvailable(id, weight, color);
            return Math.max(0, available - getInCartQty(id, weight, color));
        }

        // Simple toast helper
        function toast(msg) {
            let el = document.getElementById("trc-stock-toast");
            if (!el) {
                el = document.createElement("div");
                el.id = "trc-stock-toast";
                el.style.cssText = "position:fixed;bottom:24px;left:50%;transform:translateX(-50%);background:#1a1814;color:#faf9f6;padding:12px 20px;border-radius:8px;font-size:13px;z-index:10000;opacity:0;transition:opacity .25s;pointer-events:none;font-family:inherit;";
                document.body.appendChild(el);
            }
            el.textContent = msg;
            el.classList.add("show");
            clearTimeout(el._timer);
            el._timer = setTimeout(() => el.classList.remove("show"), 3000);
        }

        function add({ id, name, weight, color, price, image, sku }) {
            // Block if cart already holds the max available stock
            if (getRemaining(id, weight, color) <= 0) {
                toast("Already at max in stock for this item");
                return get();
            }

            const cart = get();
            const key  = itemKey(id, weight, color);
            const existing = cart.items.find(i => i.key === key);
            if (existing) {
                existing.qty += 1;
                if (sku && !existing.sku) existing.sku = sku; // backfill for older cart entries
            } else {
                cart.items.push({ key, id, name, weight, color, price, image, sku, qty: 1 });
            }
            save(cart);
            gaEvent('add_to_cart', [gaItem({ id, name, weight, color, price }, 1)], Number(price) || 0);
            if (window.trackMeta) {
                window.trackMeta('AddToCart', {
                    content_ids: [id],
                    content_name: name,
                    content_type: 'product',
                    value: Number(price) || 0,
                    currency: 'INR'
                });
            }
            return cart;
        }

        function remove(key) {
            const cart = get();
            const gone = cart.items.find(i => i.key === key);
            cart.items = cart.items.filter(i => i.key !== key);
            save(cart);
            if (gone) gaEvent('remove_from_cart', [gaItem(gone)], (Number(gone.price) || 0) * gone.qty);
        }

        function updateQty(key, qty) {
            const cart = get();
            const item = cart.items.find(i => i.key === key);
            if (!item) return;
            if (qty < 1) { remove(key); return; }

            // Cap at total stock available for this item
            const available = getAvailable(item.id, item.weight, item.color);
            const capped = Number.isFinite(available) ? Math.min(qty, available) : qty;
            if (capped < qty) toast("Only " + available + " available");

            const before = item.qty;
            item.qty = capped;
            save(cart);
            if (capped > before) gaEvent('add_to_cart', [gaItem(item, capped - before)], (Number(item.price) || 0) * (capped - before));
            if (capped < before) gaEvent('remove_from_cart', [gaItem(item, before - capped)], (Number(item.price) || 0) * (before - capped));
        }

        function clear() { save({ items: [] }); }

        function count() {
            return get().items.reduce((sum, i) => sum + i.qty, 0);
        }

        function total() {
            return get().items.reduce((sum, i) => sum + i.price * i.qty, 0);
        }

        function updateBadge() {
            const badge = document.getElementById("cart-count");
            if (!badge) return;
            const n = count();
            badge.textContent = n;
            badge.style.display = n > 0 ? "flex" : "none";
        }

        window.addEventListener("cart:updated", updateBadge);
        document.addEventListener("DOMContentLoaded", updateBadge);

        return { get, add, remove, updateQty, clear, count, total, itemKey, getAvailable, getInCartQty, getRemaining, toast, trackViewCart, gaItem };
    })();

} // end guard

// Reassurance shown next to "Proceed to Checkout" in the cart drawer and on
// /cart.html — same small dotted row as the trust strip on product pages.
// Styles are inline so it looks the same wherever the drawer opens.
window.cartTrustHTML = function (cart) {
    var pre = (cart && cart.items || []).some(function (i) { return /pre-?order|ships (in )?december/i.test(i.name || ""); });
    var items = ["Free shipping", "Cash on delivery", "7-day damage returns",
                 "Dispatched within 24 hours"];
    var dot = '<span style="width:4px;height:4px;border-radius:50%;background:#c8b8a6;flex-shrink:0;"></span>';
    var total = (cart && cart.items || []).reduce(function (s, i) { return s + (Number(i.price) || 0) * (Number(i.qty) || 1); }, 0);
    var emi = total >= window.EMI_NOTE.min
        ? '<p class="cart-emi" style="margin:-8px 0 16px;font-size:12px;line-height:1.45;color:#5c524c;">' + window.EMI_NOTE.text + '</p>'
        : '';
    return '<div class="cart-trust" style="display:flex;flex-wrap:wrap;gap:6px 16px;margin:2px 0 16px;font-size:11px;letter-spacing:.03em;line-height:1.4;color:#8a7f76;">' +
        items.map(function (t) { return '<span style="display:flex;align-items:center;gap:6px;">' + dot + t + '</span>'; }).join("") +
        '</div>' + emi;
};

// Credit card EMI is switched on in Razorpay for Axis, ICICI, IDFC, Kotak, Amex and other banks
// (HDFC and SBI card EMI and Pay Later are not). Banks set their own EMI minimums, so the line only
// shows from ₹5,000. Change the text here if more banks or Pay Later are switched on.
window.EMI_NOTE = {
    min: 5000,
    text: "Pay in monthly instalments: credit card EMI on Axis, ICICI, Kotak, Amex &amp; more at checkout."
};
