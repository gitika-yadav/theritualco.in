// netlify/functions/get-availability.js
// Public read-only endpoint. Returns, per product (+ colour), whether the
// item is in stock or sold out, based on the live `inventory` table:
//
//   in stock        -> stock > 0   (remaining units available)
//   SOLD OUT        -> stock = 0   (restock = raise stock in DB)
//
// `stock`  = remaining units (decrements on sale)
// `sold`   = lifetime units sold (audit trail)
//
// Only `active` rows are considered. Output shape:
//   {
//     "capsule-1kg": {
//        "cream":   { in_stock: true,  sold: 0, stock: 100, color: "Cream" },
//        "black":   { in_stock: true,  sold: 0, stock: 100, color: "Black" }
//     },
//     "...": { ... }
//   }
//
// Colour keys are normalised to lowercase so the front-end can look them up
// without worrying about "Cream" vs "cream".

const { createClient } = require("@supabase/supabase-js");
const { sellable } = require("./shared/stock-reserve");
const { KIT_MAP, resolveKitVariant } = require("./shared/kit-map");

const supabase = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_ANON_KEY // anon key is fine - availability is public read
);

exports.handler = async (event) => {
    try {
        // Optionally filter to a single product: ?product=capsule-1kg
        const requested = event.queryStringParameters
            ? (event.queryStringParameters.product || "").trim()
            : "";

        let query = supabase
            .from("inventory")
            .select("product_id, product_name, color, stock, sold, active, early_bird_limit")
            .eq("active", true);

        if (requested) {
            query = query.eq("product_id", requested);
        }

        const { data, error } = await query;

        if (error) {
            console.error("get-availability error:", error);
            return { statusCode: 500, body: JSON.stringify({ error: error.message }) };
        }

        // Build per-product, per-colour availability map
        const availability = {};
        for (const row of data || []) {
            const pid = row.product_id;
            const color = String(row.color || "default").toLowerCase().trim().replace(/\s+/g, "");

            if (!availability[pid]) availability[pid] = { in_stock: false, colors: {} };

            // Website-sellable units: safety stock (shared/stock-reserve.js) is held back.
            const remaining = sellable(row.stock, row.color);
            const sold = Number(row.sold) || 0;
            const inStock = remaining > 0;

            availability[pid].colors[color] = {
                in_stock: inStock,
                sold: sold,
                stock: remaining,
                color: row.color || "default",
                early_bird: sold < Number(row.early_bird_limit || 0),
            };
            if (inStock) availability[pid].in_stock = true;
        }

        // Kits: in stock in a colour only while every piece in that colour is.
        // Kits with 1 kg dumbbells also get a "<kit>-2kg" entry for the 2 kg option.
        if (!requested) {
            const stockOf = (pid, color) => {
                const rec = availability[pid];
                const c = rec && rec.colors[String(color).toLowerCase().replace(/\s+/g, "")];
                return c ? c.stock : 0;
            };
            for (const kit of Object.values(KIT_MAP)) {
                if (kit.components.some(c => c.color)) continue; // fixed-colour sets (sock trio) stay as before
                const first = availability[kit.components[0].product_id];
                if (!first) continue;
                const colours = Object.values(first.colors).map(c => c.color);
                const variants = [["", "1kg"]];
                if (kit.components.some(c => c.product_id === "capsule-1kg")) variants.push(["-2kg", "2kg"]);
                for (const [suffix, weight] of variants) {
                    const { components } = resolveKitVariant(kit, { weight });
                    const entry = { in_stock: false, colors: {} };
                    for (const colour of colours) {
                        const units = Math.min(...components.map(comp => {
                            const compColour = (comp.colorMap && comp.colorMap[colour]) || colour;
                            return Math.floor(stockOf(comp.product_id, compColour) / (comp.qty || 1));
                        }));
                        const key = String(colour).toLowerCase().replace(/\s+/g, "");
                        entry.colors[key] = { in_stock: units > 0, stock: units, color: colour, kit: true };
                        if (units > 0) entry.in_stock = true;
                    }
                    availability[kit.id + suffix] = entry;
                }
            }
        }

        return {
            statusCode: 200,
            headers: {
                "Cache-Control": "no-store",
                "Access-Control-Allow-Origin": "*",
            },
            body: JSON.stringify(availability),
        };
    } catch (err) {
        console.error(err);
        return { statusCode: 500, body: JSON.stringify({ error: err.message }) };
    }
};
