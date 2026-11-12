# Product safety sheets and the active data packages

The single ingestion source is the supplied data under `data/seed/`. Run commands from the project directory containing `package.json`.

The MR Brands source is `data/seed/Mr_Brand_RAG_Complete/data/Mr_Brand_RAG_Ready.zip`. It includes 225 catalog products, 110 prepared JSON manuals, 131 linked SDS documents, 225 searchable catalog profiles and eight policies: 474 documents in total. Its catalog includes public documentation and download URLs. Use the nested prepared ZIP, rather than the outer archive or the older original ZIP.

The separate Comfort Zone source is `data/seed/Comfort_Zone_RAG_Updated.zip`. Each brand publishes to its own Cosmos partition.

## Validate and publish

Validation parses the complete package without calling Voyage or Cosmos:

```bash
npm run data:validate:mr-brand
```

With the existing Cosmos and Voyage settings configured, publish MR Brands:

```bash
npm run data:ingest:mr-brand
```

The MR Brands command permits missing instruction manuals because the SDS-only catalog products have none. Exact product-to-SDS paths remain mandatory. Catalog profiles and safety sheets do not count as instruction manuals. Prepared JSON source quality, original page references and review flags are preserved during ingestion.

For Comfort Zone, use `npm run data:validate:comfort-zone` and `npm run data:ingest:comfort-zone`.

## Maintain safety sheets

Extract the source ZIP into a temporary working directory. Edit `products.json`, add approved documents under `safety-data-sheets/`, and link their exact relative paths through `safetyDataSheetPaths`. Update the product's prepared catalog profile when its facts change. Repack the complete source ZIP into the same path, validate, then publish the brand.

Keep public `safetyDataSheetUrls` and typed `documentLinks` separate from local file paths. A public URL alone does not approve a sheet's model applicability, revision or safety interpretation. Preserve source wording, units, component scope and version conditions.

All 140 original PDFs, extracted copies and pending review material remain available from [the SDS index](START_HERE.html). Nine copies covering `01682`, `01683`, `32061`, `32063` and `CZ12570` remain outside the active ingestion package pending the existing version/OCR review. Publishing other data does not approve those sources.

See [data maintenance instructions](../../data/README.md) and [the full setup guide](../../docs/END_TO_END_SETUP.md). No database upload is performed by validation.
