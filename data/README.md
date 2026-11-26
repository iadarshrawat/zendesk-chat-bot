# Ingestion data

The application also ships a public product supplement in [`src/data/public-catalog/products.json`](../src/data/public-catalog/products.json). It was collected on 2026-11-25 from the 17-brand portfolio on the official [Mr Brands Brands page](https://www.mrbrands.com/Brands), official US storefronts and a small set of explicitly marked retailer identities. See [the collection notes](public-catalog/README.md) for source coverage and rebuilding. It supplements structured lookup at runtime; deploying the application includes the file. It does not publish a new Cosmos revision or replace existing manuals, safety sheets or policies.

The supplied packages in this directory are the single source for ingestion. The application reads each ZIP directly; it extracts a temporary copy and removes that copy when validation or ingestion finishes.

| Brand | Source ZIP | Catalog products | Package documents |
|---|---|---:|---|
| MR Brands | `seed/Mr_Brand_RAG_Complete/data/Mr_Brand_RAG_Ready.zip` | 225 | 110 prepared JSON manuals, 131 SDS documents, 225 catalog profiles, 8 policies |
| Comfort Zone | `seed/Comfort_Zone_RAG_Updated.zip` | 41 | 40 PDF manuals, 41 documentation-link JSON references, 7 policies |

MR Brands includes Comfort Zone products within the parent portfolio. Each support brand still publishes to its own Cosmos partition. Item `123774` / model `CZ6C` belongs to the MR Brands package.

## Validate without uploading

Run from the project root:

```bash
npm run data:validate:mr-brand
npm run data:validate:comfort-zone
```

## Publish a brand

With the existing Cosmos and Voyage environment settings configured:

```bash
npm run data:ingest:mr-brand
npm run data:ingest:comfort-zone
```

Each command generates embeddings and publishes a complete replacement snapshot for its brand. Normal bot conversations search Cosmos; they do not read these ZIPs directly.

## Maintain source data

1. Extract the selected source ZIP into a temporary working directory.
2. Edit its `products.json` and applicable documents. Preserve string IDs, aliases, model identifiers and exact relative paths in `manualPaths`, `safetyDataSheetPaths` and `catalogProfilePaths`.
3. For prepared MR Brands catalog profiles, update the corresponding `catalog-profiles/<productId>.json` when changing the catalog facts it describes. Keep document types, source review flags and version notes.
4. Keep public links in `documentationUrl`, `supportArticleUrls`, `manualUrls`, `safetyDataSheetUrls`, `documentUrls` and typed `documentLinks`. Local document paths are separate from public URLs.
5. Repack the complete brand package into its original source ZIP path, validate it, then publish that brand.

Use the nested `Mr_Brand_RAG_Ready.zip` for MR Brands. The outer complete archive contains tools, original archives and audit exports; those are reference material rather than additional ingestion sources. The older archive under `originals/` has no structured URL fields.

The private `seed/` directory remains excluded from Git. Copy the supplied ZIPs to these paths on the machine running validation or ingestion. Offline unit tests use small fixtures in `test/fixtures/` and do not require the private archives.
