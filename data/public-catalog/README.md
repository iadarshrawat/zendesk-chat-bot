# Public portfolio collection

`src/data/public-catalog/products.json` contains the verified 17-brand registry, source URLs, coverage and product identities collected on 2026-11-25. `output/ticket-review-2026-11-25/product-access.json` retains the previously verified active Cosmos catalogs and adds the public supplement separately. `public-products.csv` is a readable export of the supplement.

The collection includes:

- All pages through the empty page in the anonymous Comfort Zone, Road & Home, BLACK+DECKER and VP Racing Shopify feeds. Each public variant is a separate identity; no private inventory or account APIs were used. The unrelated protein-powder label in VP Racing's store was excluded.
- All normal US brand listing pages for Scotts and Miracle-Gro, plus their published product sitemap. Product structured data establishes names, SKUs and explicit MPNs. A stale Miracle-Gro sitemap URL returned 404 and is recorded in `collectionIssues`.
- Publicly linked US Pennzoil and Quaker State product-family pages. No unpublished SKU, viscosity or pack variants were invented.
- Simoniz's public site-map identities for automotive chemicals and cleaning kits. Direct access encountered a security challenge; publicly readable indexed source content supplied identities, without bypassing that challenge. These have no verified SKUs or technical instructions.
- Reviewed public distributor/retailer identities for Elite Security, Grounds Keeper, Mr. Slider, TruConnect, TruHome, EZ Heat, EZ Chill and Scotts garden hoses. Retailer category labels are unreliable: PACOA puts Scotts hoses under EZ Chill and TruConnect cords under TruHome. Brand attribution follows the explicit product label, and these rows are marked provisional.
- Weatherbeater exterior-paint and stain families from the Mr Brands Brands page. Specific paint SKUs remain unverified. `weatherbeater.com` describes a different windows/siding business and is excluded from customer links.

This is a public-source collection, not a claim to every product on the internet or to all products distributed by Mr Brands. Licensed brands' wider ranges do not establish Mr Brands distribution, warranty coverage, service authority, stock or prices. Customer links allow only the independently verified official hosts, including when retailer data supplies a provisional identity.

The public Comfort Zone feed reuses SKU `CZ13518` for two different fans. Both source identities are retained and flagged, and SKU lookup remains ambiguous. Shared parent descriptions are excluded from variant facts; selected options determine variant size/color, and the parent title remains only in source provenance. Product pages do not become manuals or SDS links.

At runtime, `createPublicCatalogStore` supplements structured search, preserving existing models, manuals, SDS references, specifications and warranty fields when a unique public SKU matches a previously verified identifier. Source counts are explicitly scoped because the two catalogs overlap. The Comfort Zone tenant receives only Comfort Zone records; other manufacturers remain within the Mr Brands tenant. Missing technical information still uses official-source research.

Rebuild from the captured public source files (the source archive excludes Chrome profiles, credentials and customer attachments):

```bash
unzip output/ticket-review-2026-11-25/public-catalog-sources.zip -d /tmp/mrbrands-public-sources
node scripts/collectPublicCatalog/index.js /tmp/mrbrands-public-sources output/ticket-review-2026-11-25/product-access.json
node --test test/publicCatalog.test.js
```

The script reads captured sources and generates the supplemental JSON/CSV; it does not upload to Cosmos. A future collection should update the source capture and collection date and review coverage/issues before deploying the new data. Normal full-package Cosmos ingestion is a replacement snapshot and must never be run on this supplement alone.
