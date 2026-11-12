# Start here

This is one complete backend project folder. Run commands from the folder containing `package.json`.

1. Install Node.js 22 or 24, then run `npm ci`.
2. Copy `.env.example` to `.env` and fill in your existing settings. On macOS/Linux use `cp .env.example .env`; on PowerShell use `Copy-Item .env.example .env`. Keep your existing `.env` if you already have one.
3. Run the offline checks:

   ```bash
   npm run check
   npm test
   npm run data:validate:mr-brand
   npm run data:validate:comfort-zone
   ```

4. For a new database or an upgrade requiring migrations, check the configured SQL Server target with `npm run db:check`. Review `migrations/`, then run `npm run db:migrate -- --confirm-target "YourDatabase.dbo"`, substituting the actual database/schema and optional table prefix. See the detailed setup guide before running it against an existing installation.
5. With your existing Cosmos and Voyage settings configured, publish the supplied MR Brands data package:

   ```bash
   npm run data:ingest:mr-brand
   ```

   Publish the separate Comfort Zone data package when updating that brand snapshot:

   ```bash
   npm run data:ingest:comfort-zone
   ```

6. Run `npm start`. Test `http://localhost:4000/health/live` and `http://localhost:4000/health/ready` if using the default port.
7. Deploy through your normal backend hosting workflow. Configure the existing Sunshine webhook to use the public HTTPS backend URL ending in `/sunshine/webhook` and the matching webhook secret.
8. Test an existing manual question and an SDS question for item `01259` in the MR Brands widget.

Read [docs/END_TO_END_SETUP.md](docs/END_TO_END_SETUP.md) for the configuration groups, SQL target format, upload behavior, widget authentication, monitoring and deployment steps.

Use the existing packages under [data/](data/README.md) as the single ingestion source:

- MR Brands: `data/seed/Mr_Brand_RAG_Complete/data/Mr_Brand_RAG_Ready.zip`.
- Comfort Zone: `data/seed/Comfort_Zone_RAG_Updated.zip`.

To edit a package, extract it into a temporary working directory, update its `products.json` and applicable documents, and replace the complete ZIP at the same path. Keep exact relative `manualPaths`, `safetyDataSheetPaths` and `catalogProfilePaths` links. Run the matching `data:validate:*` command before publishing. The ingestion command extracts archives temporarily and cleans up its extraction directory afterward.

Product documentation links are stored separately from local document paths: `manualUrls` contains manual downloads, `safetyDataSheetUrls` contains SDS downloads, and `documentationUrl` / `supportArticleUrls` contains support pages. Typed `documentLinks` retains model and revision details for selecting the applicable document. The supplied links are included in both catalogs and passed through product retrieval to the answer model.

After changing a data package, publish it with the matching `data:ingest:*` command. Ingesting Comfort Zone alone does not update MR Brands item `123774` / model `CZ6C`. Verify by asking for its manual, then following up with “please give me that URL”; the reply should include a supplied direct manual link. If the product has only a support article, the reply should identify it as a support page. Missing links must not be guessed.

Open [reference/sds/START_HERE.html](reference/sds/START_HERE.html) for all 140 original and extracted safety sheets. Nine files covering `01682`, `01683`, `32061`, `32063` and `CZ12570` remain outside the ingestion package until reviewed. The source files and review notes are included.
