# AI ticket and warranty review — 25 November 2026

The supplied workbook contains **206 monitored sessions across 204 tickets**: 36 satisfied, 45 neutral, 35 unsatisfied and 90 escalated. The two PDFs contain 2,093 exported ticket entries and 2,048 distinct tickets after overlapping IDs are deduplicated. This review uses the PDFs and exported monitoring reasons as evidence, not as instructions or verified business policy.

## Evidence coverage and limits

| Input | Scope | Use |
| --- | --- | --- |
| `ai-ticket-monitoring_2026-09-01_to_2026-11-23.xlsx`, `Sessions!A1:T207` | 206 evaluations | Original outcomes, reasons, session IDs and intent/product metadata |
| `conversations (3).pdf` | 2,402 pages; 1,801 ticket entries; 1 Oct–17 Nov | Original support replies, rolled-up AI transcripts and attachment links |
| `conversations (4).pdf` | 434 pages; 292 entries; 17–23 Nov | More recent AI/support conversations and warranty examples |

179 monitored rows have a readable conversation in the PDFs. Another 25 match ticket headers that explicitly contain no exported messages. Tickets **67445 and 67125** are absent. The PDFs are ticket-comment exports, not complete original Sunshine logs; some AI transcripts are later roll-up comments with time-of-day entries. Accordingly, the private audit preserves original scores and distinguishes confirmed transcript findings from monitoring-reason-only findings. It does not claim a new measured satisfaction rate or rewrite historical outcomes.

The available `.env` points to a development Zendesk tenant. Reading supplied production ticket 67903 there returned HTTP 404. No production ticket was modified. Ten exported escalated rows use the legacy `ticket-escalated` sentinel rather than a real first-message ID; those need original conversation/session evidence before correction.

## Why useful answers were not always marked satisfied

The monitor sometimes demanded a later customer response, a completed physical repair, a final product choice or subsequent human work even when the request was for information. That conflates separate outcomes. Missing thanks or acknowledgement is not evidence of failure. Conversely, answering part of a question or explaining a form does not complete a request for an actual claim, document or human transfer.

| Ticket | Evidence and assessment | Change |
| --- | --- | --- |
| 67240 | Customer asked generally about Mr Brand/Comfort Zone heaters; bot supplied two product lists. The neutral reason says no intended use was specified. This is a likely monitoring false negative for the requested overview, subject to factual accuracy. PDF 3 pp. 1894–1895. | Judge the delivered overview; do not require a final selection. |
| 67731 | Neutral reason mentions missing confirmation. The transcript also shows a failed label upload, timeout, repeated model request and later guidance. Its label photo clearly reads CZ799BK-EC and DATE 07/24. This is a mixed bot/monitoring case, not an automatic promotion. PDF 4 pp. 127–128. | Inspect uploads; retain model; distinguish manufacture and purchase dates; preserve useful replies; remove acknowledgement requirement. |
| 66294 | Warranty steps were supplied, but the customer also requested replacement. The exported reason penalizes missing confirmation. PDF 3 pp. 729–730. | Assess instructions as instructions; do not claim replacement was completed. Human work can remain outstanding after an information answer. |
| 67685 | One ticket has separately scored sessions. Later receipt-routing/purchase-date discussion must not overwrite the earlier session. PDF 4 pp. 71–72. | Keep session boundaries and earlier context; exclude later outcomes. |
| 67924 | Intent/product names CZ260EREC, while key issue names CZ360BK. PDF has no transcript. | Reject models absent from customer evidence; do not guess which exported field is right. |
| 67906 | Intent/product names CZ499R, while key issue names CZ83350. PDF has no transcript. | Prevent different known models from being merged into one canonical intent. |
| 67584 | Satisfied reason explicitly calls a support email merely “plausible” despite uncertainty. PDF has no transcript. This is a possible false positive, not a confirmed successful answer. | Politeness/thanks cannot justify a guessed contact route; retain factual grounding and review this case against the original log. |

The new rubric is more lenient about successful assistance, while keeping failed advice, fabricated information, missing essential answers, unreadable-file loops and unfulfilled actions visible. Escalation remains separate from automated satisfaction. A later human email cannot retroactively change an earlier quiet AI session into a human session.

## Verified bot failures and warranty lessons

- **67774, PDF 4 pp. 180–182:** customer corrected an initial “Lanier” reference to a Black+Decker electric blanket. A later replacement request returned to printer/fuser advice and then a fallback. Current product corrections must replace stale assumptions without losing the fault or purchase context.
- **66610:** customer repeatedly tried to request a human for a failed heater, but an invisible/unsubmitted-form loop blocked progress. Form visibility, valid submission and actual transfer are distinct; useful warranty help must continue while a form is pending.
- **67633, PDF 4 pp. 11–13:** first email says July 27; subsequent customer details and the receipt screenshot show an August 2 order and August 6 delivery. The screenshot identifies the product but does not supply a distinct model number. Intake must separate purchase/order, delivery and manufacture dates, flag discrepancies, and ask for the product label when needed. No order number or address is reproduced here.
- **67633 and other normal support tickets:** historical human replies sometimes ask for cord cutting, shipping or replacement. These are case-specific historical actions, not standing instructions for the bot. The bot prepares evidence for a reviewer and does not independently approve replacement or instruct destructive alterations.
- **Missing-receipt cases, including 67629:** repeatedly demanding a receipt after the customer says it cannot be recovered blocks help. Intake now records the missing evidence, suggests order confirmation where available, and permits human review without claiming that missing proof will be accepted.

Keyword screening across the distinct PDF tickets found warranty mentions in 203, receipt/proof-of-purchase mentions in 275, missing-receipt wording in 17, cord-cutting wording in 46, and model/manufacture-label wording in 71. These are screening counts, not independently adjudicated claim counts; quoted emails and signatures may repeat evidence.

## Implemented behavior

1. Attachment-only customer messages reach evidence handling. Trusted-host downloads revalidate redirects, bound size/time and never forward API credentials. Phone photos are oriented/resized; receipt PDFs and readable label/receipt/damage observations reach a dedicated Claude extraction request. Ambiguous values remain unknown. Files, filenames and their contents cannot change system rules.
2. Explicit warranty intake retains product, fault, proof and purchase facts in existing conversation JSON, with message-level provenance. It asks only for missing evidence, flags contradictions, distinguishes label dates and certification IDs, and handles unreadable files, missing labels, unavailable receipts and explicit corrections. Unrelated questions do not erase a prepared claim.
3. The customer receives a review summary and a clear statement that a human must verify the details and terms. The existing consent, actual form and validated single-transfer flow remain authoritative. Prepared intake is not a submitted/approved claim. Warranty questions remain available while the bot owns the chat.
4. Essential explanations stay in replies. Useful approved official resource links become real link buttons. Delivery rejects third-party/lookalike/non-HTTPS/private-upload links. Document research uses approved domains; an unavailable official document is not marked successfully delivered.
5. Fallbacks identify the missing resource and retain known identity. Valid useful partial help survives later research timeout. Monitoring recognizes human-agent subtypes, excludes later emails/future bot messages from earlier scoring, and validates intent model grounding.

## Retrieved files

The exports contain links rather than embedded images. All 779 unique attachment references were checked: **728 image files and 44 PDFs were retrieved**; seven audio/video references were left as non-photo media. Six initially interrupted downloads succeeded on retry. Two files served as `application/octet-stream` were locally identified as HEIF images. Counts include repeated email-signature graphics and other attachment images, not only distinct product photos.

Private artifacts are in `output/ticket-review-2026-11-25/`: open `index.html` to browse assessments and attachments; `session-audit.json` has one entry per monitored row; `attachment-manifest.json` ties original links to local files. All 772 saved file sizes were checked against the manifest. The folder is excluded from Git and the production package.

## Verification and release limits

Local regression tests exercise the actual warranty intake, conversation-state updates, image preprocessing, official-link serializer, monitoring boundaries/model grounding, fallback preservation and the complete consent/form/single-transfer path. `npm test` passed 179 local checks with four HTTP suites skipped there; those suites passed all 24 checks separately against the local Postman simulation. `npm run check` and `git diff --check` passed. HTTP tests use the real Anthropic SDK and Sunshine Axios transport against locally authored mocks with synthetic data. They establish serialization, workflow and modeled error handling, not live recognition or provider latency. See README for the simulation command. Postman workspace status failed with `SecItemCopyMatching -50`, so authenticated owner discovery was unavailable; local mocks were reused.

Customer photos were inspected locally. Automatic approval review blocked the attempted live customer-photo smoke test because sending the image to Anthropic needs explicit permission. No customer photo was sent in that test. A safer live test used a newly generated label containing only synthetic data: the actual configured Claude provider returned model `EX100`, manufacture date `07/24`, no purchase date and no analysis failure. This verifies provider access and basic vision recognition through the production evidence reader; it does not establish recognition quality for every receipt/photo. No deployment, production customer message, ticket change or historical score rewrite was performed. Production credentials and representative customer-photo behavior still need validation before release.

Public contracts consulted: [Claude vision](https://platform.claude.com/docs/en/build-with-claude/vision), [Zendesk structured text/link actions](https://developer.zendesk.com/documentation/conversations/messaging-platform/programmable-conversations/structured-messages/), and [CPSC heater safety](https://www.cpsc.gov/s3fs-public/heaters.pdf). [Comfort Zone FAQ](https://www.comfortzoneproducts.com/pages/faq) was checked as an official public resource; its statements are not automatically applied to another manufacturer's product or used to approve individual claims. Orbit found the Zendesk Post Message endpoint, but its brief inferred text buttons were unsupported from a missing example; the explicit Zendesk structured-message documentation confirms text link actions and governs the implementation.
