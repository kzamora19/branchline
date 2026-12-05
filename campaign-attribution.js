(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.BranchlineCampaignAttribution = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const APPS = ["megaframe", "flyer", "megapost"];
  const GAP_MESSAGES = {
    NO_PRODUCTS: "No products are linked to this campaign. Link the promoted barcodes before reviewing sales.",
    NO_ASSETS: "No MegaFrame, Flyer or MegaPost asset is linked to this campaign.",
    PERIOD_NOT_ELAPSED: "The campaign period has not ended; figures are provisional.",
    PRODUCT_WITHOUT_ASSET: "Linked product is not covered by any linked campaign asset.",
    ASSET_PRODUCT_NOT_IN_CAMPAIGN: "Asset lists a product that is not linked to the campaign.",
    PRODUCT_WITHOUT_PROMOTION_SALES: "No reviewed promotion sale records this linked product during the campaign.",
    SALES_WITHOUT_PROMOTION_RECORD: "Product sold during the campaign without a reviewed promotion record; not attributed.",
    PROMOTION_OUTSIDE_VALIDITY: "Promotion sale fell outside the promotion validity dates; not attributed.",
    PROMOTION_REVOKED: "Promotion was revoked; its sales are not attributed.",
    RETURNED_EXCLUDED: "Returned invoices are excluded from attribution.",
  };

  function parseBarcodes(text) {
    const seen = new Set(), out = [];
    for (const raw of String(text || "").split(/[\s,;]+/)) {
      const code = raw.trim();
      if (!code) continue;
      if (code.length > 64) throw new Error("Barcode is too long: " + code.slice(0, 16) + "…");
      const key = /^\d+$/.test(code) ? code.replace(/^0+(?=\d)/, "") : code.toUpperCase();
      if (!seen.has(key)) { seen.add(key); out.push(code); }
    }
    return out;
  }

  function assetLinkRequest({ campaignId, app, assetRef, sha256, branchIds, barcodes }) {
    if (!campaignId) throw new Error("Select a campaign first.");
    if (!APPS.includes(app)) throw new Error("Choose MegaFrame, Flyer or MegaPost.");
    const ref = String(assetRef || "").trim();
    if (!ref || ref.length > 300) throw new Error("Enter the exact asset reference.");
    const hash = String(sha256 || "").trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error("Enter the asset's 64-character SHA-256 checksum.");
    const branches = [...new Set((branchIds || []).filter(Boolean))];
    if (!branches.length) throw new Error("Select at least one branch.");
    return { p_campaign: campaignId, p_app: app, p_asset_ref: ref, p_asset_sha256: hash, p_branch_ids: branches,
      p_barcodes: parseBarcodes(Array.isArray(barcodes) ? barcodes.join(" ") : barcodes) };
  }

  function summarize(result, branchNames = {}) {
    const attributed = Array.isArray(result?.attributed) ? result.attributed : [];
    const gaps = Array.isArray(result?.gaps) ? result.gaps : [];
    const rows = attributed
      .filter(r => r && r.branchId && r.barcode && Number(r.invoices) > 0 && Number.isFinite(Number(r.amount)))
      .map(r => ({ branch: branchNames[r.branchId] || "Authorized branch", barcode: String(r.barcode),
        invoices: Number(r.invoices), amount: Number(r.amount) }));
    const provisional = gaps.some(g => g.code === "PERIOD_NOT_ELAPSED");
    return {
      available: rows.length > 0,
      provisional,
      total: rows.reduce((sum, r) => sum + r.amount, 0),
      invoices: rows.reduce((sum, r) => sum + r.invoices, 0),
      rows,
      products: Array.isArray(result?.products) ? result.products.length : 0,
      assets: (Array.isArray(result?.assets) ? result.assets : []).map(a => ({ app: a.app, ref: a.assetRef,
        sha256: a.sha256, barcodes: Array.isArray(a.barcodes) ? a.barcodes.length : 0 })),
      gaps: gaps.map(g => ({ code: g.code, message: GAP_MESSAGES[g.code] || "Unrecognized attribution gap; review the source records.",
        barcode: g.barcode || "", asset: g.asset || "", invoices: Number(g.invoices) || 0 })),
    };
  }

  return { APPS, GAP_MESSAGES, parseBarcodes, assetLinkRequest, summarize };
});
