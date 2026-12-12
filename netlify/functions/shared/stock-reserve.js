// netlify/functions/shared/stock-reserve.js
// Safety stock kept back from the website. A colour listed here shows as
// "Out of stock" once its remaining units fall to the reserve, so the last few
// pieces are held for exchanges, damaged replacements and counting errors.
// A kit is out of stock in a colour as soon as ANY of its pieces in that
// colour reaches the reserve.
//
// Applies to customer-facing stock only (get-availability, create-order,
// Meta/Google feeds). Admin, event, creator and wholesale orders can still use
// the reserved units.
//
// Colour keys are lowercase with no spaces ("coffee" = Oat Latte).
const RESERVE_BY_COLOR = {
    coffee: 3, // Oat Latte: out of stock at 3 left (12 Dec 2026)
};

const colorKey = (c) => String(c || "").toLowerCase().replace(/\s+/g, "");

function reserveFor(color) {
    return RESERVE_BY_COLOR[colorKey(color)] || 0;
}

// Units the website may sell (never negative).
function sellable(stock, color) {
    return Math.max(0, (Number(stock) || 0) - reserveFor(color));
}

// SKU colour codes, for code paths that only have the SKU (feeds).
const SKU_COLOR = { LCF: "coffee", BLK: "black", CRM: "cream", PNK: "pink" };
function colorFromSku(sku) {
    const code = String(sku || "").split("-")[1];
    return SKU_COLOR[code] || "";
}

module.exports = { RESERVE_BY_COLOR, reserveFor, sellable, colorFromSku };
