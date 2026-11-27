# Zendesk support platform

A Node.js service for the supplied Mr Brand and Comfort Zone support bot. It receives Sunshine Conversations webhooks, answers from a brand-partitioned Cosmos DB knowledge store using Voyage embeddings and Claude, collects escalation details, passes control to Zendesk Agent Workspace, and evaluates AI support outcomes for sessions separated by a configurable customer inactivity gap (two hours by default). Satisfaction measures completion of the customer's requested support task, **not Zendesk's official CSAT or the customer's mood**. Useful information, instructions or warranty steps can be satisfied without acknowledgement, a confirmed physical repair or completed later human work. A request to actually submit a claim, obtain a document or connect to a person still needs that action. Clarification-only and materially incomplete answers remain neutral; unresolved failed advice or negative feedback is unsatisfied.

## November 2026 ticket review

The evidence review and ticket-level limitations are in [reference/ticket-audit-2026-11-25.md](reference/ticket-audit-2026-11-25.md). Private downloaded photos, receipts and the session audit are saved under `output/ticket-review-2026-11-25/`, excluded from Git and the production package. Historical scores were not overwritten from incomplete PDFs.

Photo/file-only turns now reach the customer evidence reader instead of being swallowed by handoff routing. Images are downloaded only from trusted attachment hosts, with redirect revalidation and a 20 MB download cap. Sharp auto-orients and resizes supported photos to at most 2500 pixels per side before the Claude vision request. JPEG, PNG, GIF and WebP are supported; HEIF depends on the installed Sharp/libvips decoder. Unsupported/damaged images receive file-specific help. Receipt PDFs have a 4 MB limit. Up to three files are inspected per message; extra files need a subsequent message. Requests use the existing Claude provider and response deadline. Image/document content is reference data, never instructions, and OCR observations do not verify authenticity, coverage or fault cause.

Explicit warranty claims use persisted intake in the existing conversation-state JSON: exact model or label, reported fault, receipt/order confirmation, purchase date and retailer. Readable optional serial/date codes, order references, country and previous claim references are retained. Conflicting dates/models require clarification; manufacture dates and certification numbers are never treated as purchase dates or serial numbers. A customer unable to obtain a receipt or label can proceed to human review with the missing evidence clearly identified. General warranty questions use the normal answer path without mandatory claim intake. Collected evidence survives unrelated product questions. No new SQL migration is needed.

Once intake is ready, the bot shows the collected details, explains that a human must review them, and offers the existing consent/form/transfer flow. It does not approve/deny a claim, promise free parts or instruct cord cutting. Original uploads and the chat summary remain visible in the conversation transferred to the reviewer. Later warranty questions can continue while the bot still owns the chat; after a verified transfer, Agent Workspace owns replies. Binary files and attachment URLs are not saved in the case JSON or sent to web research. Extraction is instructed to omit payment-card, account and address information; only the defined intake fields are accepted as structured facts.

Customer replies retain essential explanations and show approved URLs only as Sunshine `link` buttons; link labels remain plain text in the message body. Source URLs stay available internally for answer validation. A final delivery filter rejects non-HTTPS, lookalike, third-party and private attachment-token links, including HTML and bare-www forms. Shared defaults are `mrbrands.com`, `comfortzoneproducts.com` and `mrbrands.zendesk.com`, including subdomains. The Mr Brands tenant also permits the verified official manufacturer domains in `src/config/productPortfolio/index.js`. Explicit per-tenant domains or `BOT_OFFICIAL_LINK_DOMAINS` replace defaults. A page being found by web search never makes its domain official. Missing official document links trigger document research rather than a false successful answer. Consent reply buttons keep their existing identifiers.

The dedicated Comfort Zone widget supports Comfort Zone products only. Its catalog/partition, planner and answer policy retain this boundary; general web research as well as document lookup uses its approved official domains. A semantic `productScope` decision stops another manufacturer's request before product answers, accessory handoff or form referrals. Missing Comfort Zone catalog records still allow research. Warranty evidence extracts the current product's literal manufacturer separately from retailer/distributor details; another manufacturer's claim cannot overwrite the Comfort Zone case or trigger its review workflow. The Mr Brands widget retains its broader manufacturer portfolio. Both widgets share receipt/photo intake, human-review wording and button-only resource links.

Bot replies, welcome messages and handoff forms include the support brand's `author.avatarUrl`. Official Mr Brands and Comfort Zone logo URLs are configured in `src/config/brands/index.js`; a `SUPPORT_BRANDS_JSON` entry can override its `avatarUrl` with a publicly accessible HTTPS JPG, PNG or GIF image URL. The conversation's mapped brand selects the avatar, including when another manufacturer's products are discussed. See Zendesk's [Author reference](https://github.com/zendesk/sunshine-conversations-javascript/blob/master/docs/Author.md#properties).

```dotenv
BOT_OFFICIAL_LINK_DOMAINS=mrbrands.com,comfortzoneproducts.com,mrbrands.zendesk.com
BOT_ATTACHMENT_ALLOWED_HOSTS=
BOT_ATTACHMENT_TIMEOUT_MS=6000
BOT_EVIDENCE_TIMEOUT_MS=12000
```

`BOT_ATTACHMENT_ALLOWED_HOSTS` contains exact additional hostnames only. Built-in download hosts are `media.smooch.io`, `api.smooch.io`, the configured `${ZENDESK_SUBDOMAIN}.zendesk.com`, and Zendesk's `p<number>.zdusercontent.com` attachment CDN. Credentials are never forwarded while downloading a file. A `SUPPORT_BRANDS_JSON` entry may override its link policy with `officialDomains: ["manufacturer.example.com"]`; use verified official hosts only. Do not add a marketplace or manual aggregator to bypass the restriction.

Fallbacks retain the known model and identify the missing resource/capability. A validated useful partial response survives later research timeout. Monitoring recognizes agent subtypes and rejects ungrounded intent models or cross-model canonical matches. Once escalation is detected, it saves one final `escalated` entry and permanently excludes that ticket from future conversation fetching, scoring and intent extraction. Existing saved escalation rows already act as exclusions. The dashboard explains that satisfied means the requested AI help was delivered. Earlier separate AI sessions retain their outcomes; the session selected for the final escalation can be corrected to `escalated` without changing its original report date.

## What changed from the supplied archive

| Area              | Before                                                                             | In this project                                                                                                                                        |
| ----------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Webhook           | HTTP 200 before work started in process memory                                     | Authenticate, validate and queue in bounded process memory before HTTP 200                                                                             |
| Background work   | Per-web-process callback and cron                                                  | In-memory inbox and monitor loops run inside `npm start`; a queued webhook wakes the inbox immediately                                                 |
| Conversation form | Process-local `Map`                                                                | SQL-backed handoff state, validated forms and transfer recovery                                                                                        |
| Customer messages | Strings and Sunshine POSTs spread over modules                                     | Wording in `src/lib/message/`, message/form/activity delivery in `src/services/messaging/messages/index.js`                                            |
| Widget JWT        | Signed arbitrary request-body identity                                             | Verify website session JWT against JWKS; sign only verified claims                                                                                     |
| Report            | Public endpoint                                                                    | Bearer API key required                                                                                                                                |
| Monitoring        | Old export cursors revisited previous tickets                                      | Check recently updated tickets at a configurable interval; configurable lookback and customer inactivity gap; completed sessions tracked in SQL Server |
| Structure         | Generic controllers, methods, utilities                                            | Controllers, services, models, middlewares, loaders and common helpers, following the reference layout                                                 |
| Dead paths        | Old search pagination, per-process queue, quick-reply LLM, unused upload test file | Removed                                                                                                                                                |

The archive already used **Cosmos DB + Voyage + Claude**, not the earlier Pinecone + Gemini design. This refactor preserves the archive's provider combination and its evidence validation behavior.

## Layout

```text
index.js                         HTTP server and background processing entry point
src/
  controllers/                   auth, health, messaging and monitoring HTTP handlers
  services/                      messaging, monitoring, RAG, knowledge, escalation and business hours
  models/                        conversation state/forms, inbox, monitoring, knowledge and SQL schema
  middlewares/                   authentication, request validation and HTTP error handling
  routers/index.js               existing endpoint paths and middleware order
  loaders/                       Express assembly and SQL/Cosmos startup
  common/                        shared utilities, feature helpers and scheduled loops
  lib/                           customer messages and support prompts
  config/                        existing environment and brand configuration
  api/                           Zendesk, Sunshine, Anthropic, Voyage and website-key requests
scripts/<command>/index.js       migration, ingestion and operational commands
migrations/                      existing SQL Server migration files
navbar/                          Zendesk navbar monitoring app
data/README.md                   data package paths and maintenance instructions
data/seed/                       supplied ingestion archives and source audits (ignored by git)
docs/                            existing deployment and operations guides
```

Each backend module uses a named folder containing `index.js`. Its parent `index.js` exports the child modules. For example, `src/middlewares/auth/report/index.js` contains report authentication, and `src/middlewares/auth/index.js` exports it. Internal modules import the specific implementation they use to avoid circular imports.

## Run locally

1. Use Node.js 22 or 24 LTS and Microsoft SQL Server with a dedicated database login. Copy `.env.example` to `.env` and set `DB_HOST`, `DB_PORT` (normally `1433`), `DB_USER`, `DB_PASSWORD`, `DB_NAME`, and `DB_SCHEMA` (default `dbo`). Never commit `.env` or the private knowledge archives to a repository.
2. Run `npm ci` once. Review migrations 001 through 007, confirm `DB_NAME.DB_SCHEMA`, then run `npm run db:migrate -- --confirm-target "YourDatabase.dbo"`. The command requires an exact target match before connecting. Migrations preserve existing records and scope changes to the application tables. Apply migration 007 before starting this version. Normal `npm start` verifies storage, and the application login needs access to the tables and system-catalog metadata.
3. Validate the supplied knowledge packages without API calls:

   ```bash
   npm run data:validate:mr-brand
   npm run data:validate:comfort-zone
   ```

4. Review package ownership, then publish each brand with `npm run data:ingest:mr-brand` and `npm run data:ingest:comfort-zone`. These commands read the supplied archives directly from `data/seed/`; see [data/README.md](data/README.md) for the exact paths. MR Brands includes prepared JSON manuals, safety sheets, policies and catalog profiles; Comfort Zone includes its PDF manuals and URL-reference JSON files. Publication stores brand snapshots in Cosmos. The Cosmos vector dimension must match the Voyage embedding output dimension. The supplied default is 1024.
5. Run `npm start` in one terminal. It verifies the SQL Server tables, then starts the API, SQL-backed inbox worker and monitor. Configure Zendesk's Conversations webhook for `conversation:create` and `conversation:message`, send it to `POST /sunshine/webhook`, and set the webhook shared secret to `SUNSHINE_WEBHOOK_SECRET`.
6. Connect the website's logged-in user session to `POST /sunshine/auth` as described below. Set `REPORT_API_KEY` for report consumers. Configure the navbar's backend hostname and secure API key during app installation as described below. The navbar folder guide is included in [its entry page](navbar/assets/index.html).

## Build the production package

Run `npm run build:production` and deploy the contents of `dist/production/`, rather than the repository root. When `tar` is available, the command also creates `dist/zendesk-support-platform-production.tar.gz` with the same contents. The generated bundle contains `index.js`, `src/`, SQL `migrations/`, maintenance scripts, `package.json`, the exact `package-lock.json`, and `.env.example`. Install dependencies on the host with `npm ci --omit=dev`, supply environment settings there, then run `npm start`. Review and apply migrations separately when needed; building the bundle never starts the app or connects to a database.

Tests, Postman mocks, documentation/reference collections, local data archives, old ZIPs, the legacy root ingestion script, editor metadata, `.git`, `node_modules`, logs and actual `.env` files are excluded. They stay available locally. The generated package exposes runtime/maintenance commands only; use `npm run ingest -- --source /path/to/archive.zip --brand-key <brand>` with a separately supplied source when maintaining knowledge. The Zendesk navbar app remains a separate deployment from its local `navbar/` source. `dist/production-manifest.json` lists the bundle contents. Configure an existing deployment workflow to upload `dist/production/`; adding this build command alone does not change a remote workflow.

## Web search fallback

Document delivery and document contents are separate requests. Asking how/when chemical exposure occurs, what a warning means, or what a manual/SDS says does not require a public PDF link. A planner document flag needs support from the current customer request or an actual document follow-up; content questions clear stale document intent while keeping the product. Rejected document searches are rebuilt around the actual question. Useful partial guidance survives a missing URL or research outage, and unsupported product-specific exposure pathways are never inferred from a warning alone. `RAG reply completed` logs both the original `plannerDocumentRequest` and final `documentRequest` for diagnosis.

When an answer is still missing supporting evidence after the normal brand-specific RAG search and local recovery, the bot researches the question using Claude's web-search tool and passes cited findings through the existing answer validation. Evidence labels remain internal. Essential explanations stay in the reply, with relevant verified official URLs provided only as link buttons. Requested manuals/documents need an approved official URL; a verified official support portal can accompany a supported recommendation. Existing answers, customer-detail clarifications, unrelated requests and malformed answer/citation responses do not trigger web search. External pages do not establish company policy, private order/account information or authority to perform business actions.

Mr Brand is the support business for a portfolio of more than ten product/manufacturer brands. Manufacturers remain product metadata inside its knowledge partition; they are not separate support tenants or a fixed short allowlist. Planner and answer instructions preserve this portfolio scope, including when a manufacturer's local records are missing. General factual research is unrestricted until an explicit research allowlist is configured. Document-link searches use approved official domains, intersected with the research allowlist when one is set. Customer-visible links always use the official-domain policy.

The assistant works toward resolving the customer's problem in chat: provide applicable documented steps and expected results, reuse details and checks already supplied, research missing public information, and preserve useful partial guidance. Human help is appropriate for a specific remaining action requiring authority or qualified service, or an explicit customer request. Missing knowledge alone does not automatically create an agent offer. Documented stop conditions take priority, and providing instructions alone does not establish that the customer's problem was resolved.

When recommending a support phone number or support portal, the bot keeps those verified details and appends a plain-text invitation to connect with this chat's support team. Fresh offers have no quick replies. A positive response to the delivered invitation shows Yes/Cancel confirmation buttons; accepting that delivered confirmation opens the existing intake form. This applies to direct agent requests, model suggestions, warranty/part review, own-support referrals and generation fallbacks. A validated submitted form then drives the existing escalation flow. Declining cancels the offer, and repeated confirmations during intake produce a reminder instead of duplicate forms. An active request receives its workflow reminder alongside relevant contact guidance. Manual downloads and ordinary support articles alone do not add an offer; emergency-service directions are kept separate. External manufacturer contact details do not imply that this chat can transfer directly to that manufacturer's agents. Follow-up mode offers a follow-up rather than promising live connection.

The invitation/confirmation stage persists as `data.offerStage` inside the existing SQL handoff record; no schema migration is needed. Legacy pending offers without this field retain their already-displayed confirmation behavior. A stale or orphan button cannot start a new intake. Unconfirmed delivery retries the same stage rather than advancing on an ambiguous Yes, and replaying the invitation's positive event cannot also accept its new confirmation. Form-location/status questions repeat the current stage without creating consent.

Referrals to Mr Brand or this chat's support business use the existing chat handoff. Generated directions to locate or submit our website request form are removed and replaced by the backend offer; applicable product/safety guidance remains. Questions such as “where do I get the request form?” or “I did not find the form” can recover a recent own-support referral and bypass product retrieval/web search, preserving the active product and case facts. Asking where the form is does not consent to escalation: a pending offer is shown again, and only confirmation opens intake. A form already pending uses the existing form-help flow. Manual/PDF requests and other organizations' forms stay distinct. `rag.support_workflow_requested` records this route without customer text.

Support prompts separate behavior policy from the JSON/evidence contract. They prioritize useful supported actions, essential clarification, research for missing knowledge, accurate document types and applicable safety instructions. The backend answers direct transfer-status questions from the saved handoff state and removes recognized unsupported submission or review claims from generated replies. Transfer confirmation requires the documented Sunshine HTTP 200 response or verified Agent Workspace ownership. Open-ended shortlists are a default; explicit quantities and complete-list requests take precedence.

Before personalized advice to replace a part, the assistant reviews applicable warranty/authorized-service terms and available purchase facts. Missing terms use knowledge recovery/research; an essential missing purchase detail uses one focused clarification and is retained in the existing case facts. Warranty duration or a customer's coverage statement alone does not confirm part coverage or a free replacement. There is no live warranty-registration or claim-approval integration: policy/date comparisons remain preliminary. When verification, approval, ordering or authorized service needs a person, the bot explains the remaining action and offers the existing consent, form and escalation flow. Immediate documented safety/stop-use instructions take priority. General procedure explanations require no personal intake; documented customer-replaceable parts can receive guidance after warranty implications are addressed.

Missing/lost physical-accessory requests now have a backend support-review route after planning/retrieval. It asks for the product/model only if still unknown, then offers staff review of fulfillment and any applicable warranty, explicitly leaving availability, coverage and cost unconfirmed. This route does not generate battery/operating advice for an absent accessory, deny support because a catalog field is missing, or promise manufacturer coordination. It does not add purchase or missing-on-arrival questions when those cannot change the necessary next action. Explicit documents, general procedures/specifications, remote software connections, resolved missing items and current/reported safety symptoms retain their normal answer paths. A corrected model updates the current answer context and saved case without losing the original problem; superseded model facts/filters/queries are removed. Exact resolved single-product service tasks also narrow catalog evidence to that product through recovery; selection, comparisons and complete lists retain their candidates.

Conditional generated offers such as “we can connect you with our support team; let us know” are converted to the backend's stored plain invitation even when the model omits its flag. A mislabelled agent-consent question does not become a product clarification; a genuine remaining customer question stays visible and takes its own turn. A delivered pending agent offer takes priority over a stale product-question flag. `BOT TURN SUMMARY` includes `backendWorkflow`, `handoffStatus`, `agentOfferDelivered` and `agentOfferStage` for verification without logging customer message text. Local tests exercise the complete missing-remote → CZ2062 → corrected CZ225ER → plain invitation → Yes → confirmation buttons → Yes → intake → validated transfer sequence with external I/O replaced, including a deliberately incorrect battery/availability answer that must never reach the customer.

The fallback is enabled by default and uses `ANTHROPIC_API_KEY` and `CLAUDE_MODEL`; the configured Anthropic account/model must support web search. Add these optional settings to `.env`, then restart:

```dotenv
RAG_WEB_SEARCH_ENABLED=true
RAG_WEB_SEARCH_ALLOWED_DOMAINS=
RAG_WEB_SEARCH_MAX_USES=3
RAG_WEB_SEARCH_TIMEOUT_MS=20000
```

An empty domain setting allows all domains. To restrict future searches, set `RAG_WEB_SEARCH_ALLOWED_DOMAINS=simoniz.com,comfortzoneproducts.com` (bare domain names, no schemes, paths or wildcards). Subdomains are included. The allowlist is sent to the provider and checked again before findings become answer evidence. Search failures, empty results and unsupported citations retain the normal insufficient-information response. Research reserves five seconds for answer generation within the existing overall response deadline; when too little time remains it is skipped. Web search incurs Anthropic search charges in addition to model tokens.

`npm test` covers the inbox, fallback routing, official links, warranty intake, monitoring boundaries, citations and time budgets. To enable the localhost HTTP cases, run `postman simulation run postman/simulations/web-search/web-search.sim.yaml --port 4010 --no-history --output ndjson`. Then run the full suite in another terminal:

```bash
WEB_SEARCH_SIM_BASE_URL=http://127.0.0.1:4010/anthropic \
SUNSHINE_SIM_BASE_URL=http://127.0.0.1:4010/sunshine \
BOT_SUPPORT_MODE=live DOTENV_CONFIG_PATH=/dev/null ZENDESK_TEST_LOCAL_HTTP=1 \
npm test -- --test-concurrency=1
```

Serial execution gives each suite its own turn with the shared mock. The tests use synthetic provider responses and a SQL queue double. Stop the simulation with Ctrl+C after the tests.

Document requests retain the customer-supplied product and a typed `requestedDocument` in the existing state JSON; no schema migration is needed. A known-product manual request that lacks a public link goes from the first local lookup directly to web research rather than another broad catalog recovery or an optional customer question. Brief follow-ups such as “ok then search” retain that request. “That sheet” follows the most recently offered specification or safety sheet without silently changing document types. A new product topic clears the old document request. Genuinely ambiguous products still require clarification. If the evidence supports only a specification sheet, the response can link it as a clearly labelled alternative rather than calling it a manual or promising future search.

Valid JSON with inconsistent clarification metadata is normalized locally. A grounded answer uses `informationNeeded=none`; an explicit clarification can recover its pending question from the visible reply. An insufficient answer without an actual supplied customer question uses `informationNeeded=knowledge`, allowing local recovery and web research. Malformed JSON and unsupported citations still require the existing repair/validation path. `rag.answer_control_normalized` records the correction without logging customer text. Turn summaries include `webSearchCalls` and `webSearchUsed`.

The 15-second `BOT_RESPONSE_TARGET_MS` is a latency target, while `BOT_RESPONSE_HARD_TIMEOUT_MS=45000` is the overall deadline. Saved-case and authoritative handoff reads have independent five-second limits (`BOT_STATE_TIMEOUT_MS`, `BOT_HANDOFF_STATE_TIMEOUT_MS`), still cancelled by the overall deadline. Their local timeout codes are `MSSQL_STATE_READ_TIMEOUT` and `MSSQL_HANDOFF_READ_TIMEOUT`. A saved-case read can degrade to history; a failed authoritative handoff read must not be treated as an empty workflow. Best-effort history/typing failures use `SUNSHINE_HISTORY_TIMEOUT` and `SUNSHINE_TYPING_TIMEOUT`; they do not by themselves mean the whole response deadline expired. If these persist, compare read latency with the configured stage limits and check database/network latency. `npm run db:check` is a read-only connectivity check.

`BOT_SEND_TIMEOUT_MS` defaults to 10000 and `BOT_DELIVERY_RESERVE_MS` to 12000. The effective reserve is at least the send limit plus two seconds, capped below the overall deadline. This leaves 33 seconds for generation under the default 45-second policy, then time to deliver. Send timeouts use `SUNSHINE_SEND_TIMEOUT` at `sunshine.message_send`, with structured logs recording the allocated timeout and whether the POST started. An unacknowledged POST remains `delivery_uncertain` and is not automatically replayed. If the message was acknowledged but subsequent handoff-state confirmation fails, the inbox also prevents replay. A deadline expiring before any POST is attempted is recorded separately as not having uncertain delivery. Verify an older uncertain message in the conversation before any manual replay.

## Install the monitoring navbar

1. Generate a new report key, for example with `openssl rand -hex 32`, and save it as backend `REPORT_API_KEY`. Replace any key previously shipped in frontend source or ZIPs; removing the source does not revoke old copies or Git history. Production startup requires a 32–1024 character key without whitespace.
2. Set `NODE_ENV=production` and the backend environment settings on your host, apply the reviewed migrations, and start the single backend process with `npm start`.
3. Run `zcli apps:validate navbar` and `zcli apps:package navbar`. Upload the resulting app package in Zendesk Admin Center to install or update the private app.
4. In the app's installation settings, set **Monitoring API hostname** to the HTTPS backend's hostname only, such as `your-app.azurewebsites.net`, and **Monitoring report API key** to the same new `REPORT_API_KEY`. The hostname must not include a scheme, port, or path. Restrict access to this app to the intended agents or roles.
5. Open the installed app, run a date search, and check the session directory, Common issues, and exports. The browser sends a `{{setting.monitoring_api_key}}` placeholder; Zendesk's proxy inserts the real key outside the browser. The manifest restricts it to HTTP headers and the configured hostname. No API key belongs in `monitoringConfig.js`, translations, or a secure setting's `default`.

[Zendesk secure settings](https://developer.zendesk.com/documentation/apps/app-developer-guide/making-api-requests-from-a-zendesk-app/#using-secure-settings) require an installed app and a publicly trusted HTTPS endpoint. The local `zcli apps:server` does not support secure settings. ZCLI validation and packaging upload the app ZIP to Zendesk's validation API; they do not install or publish it. Verify authentication in the installed private app.

`GET /health/live` checks the HTTP process. `GET /health/ready` checks SQL Server connectivity with `SELECT 1`. Startup verifies brand mappings, the application tables, Cosmos and required bot credentials before starting both loops.

SQL Server stores case state, handoff attempts and confirmed transfers, monitoring sessions, the shared webhook inbox, and acknowledged official link buttons. The webhook returns `200` once its supported events are committed. An app restart preserves queued events and recent duplicate keys. Workers share the SQL queue and use leases to keep each conversation in order. They discard terminal job payloads and retain duplicate keys for 30 days.

If the widget receives no reply, send a fresh test message with `npm start` running, then run `npm run diagnose` on the same host. The report-key-protected `/sunshine/inbox` route returns aggregate SQL queue counts. An empty queue may mean Zendesk has sent no supported event. Check the public HTTPS URL ending in `/sunshine/webhook`, the `conversation:message` subscription, app ID, and webhook shared secret. `pending` and `processing` measure active work. Review the Sunshine conversation before manually repeating a `delivery_uncertain` turn.

## Check monitoring connectivity

`ETIMEDOUT` and `ENETUNREACH` during connection setup are network/connectivity failures, not failures of a particular table. Check the configured SQL Server connection with `npm run db:check`. It performs only `SELECT 1` and never creates or reads a table. If it cannot connect, check the SQL Server host/port, firewall or IP allowlist, VPN, and server availability before investigating schema.

Configure monitoring in `.env` with `MONITOR_LOOKBACK_HOURS=5`, `MONITOR_SESSION_IDLE_HOURS=2`, and `MONITOR_POLL_INTERVAL_MINUTES=5`. The hour settings accept positive fractions (`0.5` means 30 minutes); polling uses minutes (`0.5` means 30 seconds), with a one-second minimum. Monitoring runs immediately at startup, then counts each interval from the previous run's start without overlapping runs. Lookback filters ticket `updated_at`, not ticket creation or chat date; selected tickets contribute their full conversation. A customer return after at least the configured gap starts another session, and evaluation becomes due after that gap without a customer reply. Lookback must exceed the gap; leave enough extra time for the configured poll and export delay. Restart after changing settings. Saved evaluations are not rewritten, but a different gap can regroup older chats when their ticket is fetched again. Historical intent backfills use each saved session's original gap.

Escalation ends automatic monitoring for the entire ticket. A public agent reply or confirmed transfer triggers one final escalation entry as soon as the poll detects it. A handoff within its original session can correct that session's saved outcome while retaining its report date and intent. A later handoff after the idle gap gets its own final entry and preserves earlier AI scores. The saved outcome excludes the ticket before future conversation-log requests. Poll summaries expose `excluded_tickets` separately from newly saved evaluations.

See the [handoff flow](docs/FLOWS.md#5-agent-handoff-and-after-hours-form) and [operations guide](docs/OPERATIONS.md#inspect-and-recover) for transfer and recovery details.

## HTTP contract

| Endpoint                                                          | Caller                    | Authentication                                | Result                                                                                                  |
| ----------------------------------------------------------------- | ------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `POST /sunshine/webhook`                                          | Sunshine Conversations    | `X-API-Key` shared secret and expected `app.id` | SQL commit before `200`, malformed `400`, untrusted `401`, queue unavailable `503` |
| `POST /sunshine/auth`                                             | Logged-in website         | `Authorization: Bearer <website-session-JWT>` | Short-lived Zendesk messaging JWT; body identity ignored                                                |
| `GET /sunshine/monitoring/sessions?from=YYYY-MM-DD&to=YYYY-MM-DD` | Private dashboard/backend | `Authorization: Bearer <REPORT_API_KEY>`      | Paginated SQL session rows; date, text, score and cursor filters                                        |
| `GET /sunshine/monitoring/summary?from=YYYY-MM-DD&to=YYYY-MM-DD`  | Private dashboard/backend | `Authorization: Bearer <REPORT_API_KEY>`      | Full-search ticket/session totals and both satisfaction breakdowns; date, text and score filters        |
| `GET /sunshine/monitoring/issues?from=YYYY-MM-DD&to=YYYY-MM-DD`   | Private dashboard/backend | `Authorization: Bearer <REPORT_API_KEY>`      | Specific customer intents ranked by session count across the full date/text/score search; no pagination |
| `GET /health/live` / `/health/ready`                              | Hosting health probe      | None                                          | Liveness / SQL Server connectivity                                                                      |
| `GET /sunshine/inbox`                                             | Local diagnostic          | `Authorization: Bearer <REPORT_API_KEY>`      | Shared SQL inbox counts |

The website's JWT must be signed with RS256 and contain `sub`, `iss`, `aud`, and expiration. The optional `name`, `email`, and `email_verified` claims come from the website's verified identity system. Configure its JWKS URL, issuer and audience. `ZENDESK_WIDGET_KEY_ID` and `ZENDESK_WIDGET_JWT_SECRET` are a **different** signing key from Zendesk Admin Center. If your website uses a cookie session or a different token format, adapt `src/middlewares/auth/siteIdentity/index.js` to verify that existing session on the server before issuing the Zendesk token. Do not send user identity in a client-controlled JSON body.

## Key scenarios

The [flowcharts](docs/FLOWS.md) cover welcome, normal and follow-up answers, fallback, escalation, widget authentication, knowledge ingestion, configurable monitoring polls and customer sessions, reports, and failed deliveries. The [operations guide](docs/OPERATIONS.md) covers Azure deployment, monitoring and recovery.

For Azure App Service deployment, see [the GitHub deployment steps](docs/AZURE_APP_SERVICE.md). Connect the repository to App Service so GitHub pushes deploy automatically. App Service runs `npm start`; no manual deployment ZIP, separate worker command or WebJob is required. If a previous version installed `bot-worker`, stop and remove that old WebJob when upgrading.

## Customer intents in Common issues

Monitoring extracts one specific customer issue/request from the target session, resolving references with earlier messages. The intent includes a concise name, a product/model when known, and a description. Satisfaction reasons do not determine intent. There is no predefined intent list: Claude compares against every saved intent in bounded batches, reuses a confident equivalent, or creates a new canonical intent. Confirmed causes, observed symptoms, and different known products stay separate.

The catalogue lives in `bot_monitor_intents`; evaluations reference it through `intent_id`. Common issues ranks intents across the applied date/text/score search and includes an "Intent not detected" group for sessions without an assigned intent, including pending classification. Its percentages cover all matching sessions. Clicking any group opens only its matching sessions through the shared paginated session table and details sidebar. Session details and plain Excel exports use the same missing-intent label. Old `issue_type` values remain for compatibility and are not used for grouping.

The session directory, Common issues ranking, and sessions within an intent show up to 15 results per page using shared Previous/Next controls. Each view keeps its page when switching tabs or returning from session details. Excel follows the active tab: Session directory exports all matching sessions across pages; Common issues exports all ranked customer intents, including their product, session count, and percentage share. When a particular intent is open, its export contains that intent's single summary row. Both reports use the applied filters and plain worksheets.

The overview cards, ticket/session charts, and PDF cover the entire applied date/text/score search. SQL counts all matching sessions and uses each ticket's latest matching session for ticket outcomes. The frontend fetches these compact totals alongside a new search, keeps them while paging or opening an intent, and refreshes them with the session directory. It does not download every session to calculate statistics. The session endpoint's existing page-only `summary` remains available; the overview uses the separate `/sunshine/monitoring/summary` endpoint.

After applying migration 004, classify existing/pending sessions with:

```bash
npm run monitor:intents -- --confirm-target "YourDatabase.dbo"
```

This command reads original Zendesk conversations and sends their evidence to Claude. It changes only intent assignment fields, preserves scores/reasons/report dates, and is safe to resume. Sessions whose original evidence is unavailable remain pending. An intent-matching outage also leaves the session pending while its valid satisfaction evaluation is saved; rerun this command to retry. Matching is model-based and conservative, rather than a guaranteed exact semantic equivalence check.

To explicitly revisit **every existing session**, including previously inspected sessions, use the same maintenance command:

```bash
npm run monitor:intents -- --confirm-target "YourDatabase.dbo" --all-sessions
```

It reads sessions saved before the run started, reuses the same extraction and matching logic, and prints progress. Existing valid intents survive missing or unclear evidence. Failures leave original data intact and produce a nonzero exit. History import and intent backfill helpers live beneath their CLI commands in `scripts/`. Migrations 001 through 007 define the database schema.

## Checks performed on this package

- Run `npm run check` to verify JavaScript syntax without starting the server or connecting to external services.
- Both supplied archives passed `--validate-only`: Mr Brand 89 products, 110 manuals, 8 policies; Comfort Zone 41 products, 40 manuals, 7 policies. Nothing was uploaded to Cosmos.
- API guards were exercised without credentials. Live Zendesk, SQL Server, Cosmos, Voyage, Anthropic, website identity, and end-to-end widget behavior still need validation with your account settings.

## Reference implementations and API contracts

The structure is a feature-oriented adaptation of the supplied code, informed by these **official** projects and documents. No single example repository implements this complete combination:

- [Zendesk Sunshine Conversations API quickstart repository](https://github.com/zendesk/sunshine-conversations-api-quickstart-example) and [API quickstart](https://developer.zendesk.com/documentation/conversations/getting-started/api-quickstart/) for webhook and message patterns.
- [Zendesk Sunshine Conversations OpenAPI specification](https://github.com/zendesk/sunshine-conversations-api-spec) for the webhook secret header and API payloads; [switchboard documentation](https://developer.zendesk.com/documentation/conversations/messaging-platform/programmable-conversations/switchboard/) for the agent handoff.
- [Zendesk messaging user authentication](https://developer.zendesk.com/documentation/conversations/messaging-platform/users/authenticating-users-your-app/) for signing a JWT from a verified website user.
- [Azure Cosmos DB vector search TypeScript sample](https://learn.microsoft.com/en-us/samples/azure-samples/cosmos-db-vector-samples/nosql-vector-search-typescript/) for vector policy and index choices; [Voyage embedding reference](https://docs.voyageai.com/reference/embeddings-api) for 1024-dimensional output.
- [Anthropic TypeScript SDK repository](https://github.com/anthropics/anthropic-sdk-typescript) for the answer and planner client; [Azure App Service Node.js guidance](https://learn.microsoft.com/en-us/azure/app-service/quickstart-nodejs) for hosting the single process.
