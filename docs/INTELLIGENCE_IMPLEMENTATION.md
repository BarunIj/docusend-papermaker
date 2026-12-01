# Deal Intelligence and Due Diligence implementation

This document records the architecture, research, implementation, validation, and deployment requirements for the two intelligence features. It describes observed behavior and separates implemented capabilities from unverified integrations. Research was performed on 2026-11-30; the source references below are pinned to inspected commits.

## Existing application

The repository starts from standalone commit `e40beac8974b1e7417eb31b5be2147b60925cd9b`. The application uses Next.js 14 with both Pages Router and App Router, React 18, TypeScript, Tailwind, Prisma 6.5, PostgreSQL, NextAuth, Tinybird, and Trigger.dev 4. The repository requires Node 24 or newer and npm 11. Existing storage adapters support S3-compatible storage and Vercel Blob. Existing AI adapters use OpenAI and Google Vertex.

The most relevant existing components are:

| Component                                    | Existing behavior and integration boundary                                                                                                                                                                                |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prisma/schema/team.prisma`                  | Team membership, active/blocked state, roles, and room-scoped member assignments.                                                                                                                                         |
| `prisma/schema/schema.prisma`                | Identified viewers and viewing sessions, session verification status, downloads, and conversations. Page-duration events are stored separately in Tinybird.                                                               |
| `prisma/schema/document.prisma`              | Documents, immutable version identities, original files, primary versions, content types, pages, and storage references.                                                                                                  |
| `prisma/schema/dataroom.prisma`              | Room-document membership and viewer access controls. Existing request-list tasks are externally visible; internal follow-ups and audit notes must not enter that surface.                                                 |
| `lib/api/auth/with-session-team.ts`          | Re-reads active team membership for each internal API request and supports permission/role/room gates. New resource queries must additionally constrain their owning `teamId`.                                            |
| `lib/api/rbac`                               | Role permissions and room entitlements. The default denial for room-scoped members on unspecified internal surfaces must be preserved.                                                                                    |
| `lib/tinybird`                               | Existing page-view datasources, analytical queries, and publication paths. New intelligence reads must retain team/session scope and deduplicate source event identifiers.                                                |
| `ee/features/ai/lib/trigger`                 | Existing document-type processing, OpenAI file/vector-store integration, Trigger retries, and progress metadata. Existing spreadsheet-to-markdown output does not preserve sufficient cell references for audit evidence. |
| `ee/features/workflows/lib/engine.ts`        | Existing engine executes email/domain routing rules. It does not establish that new intelligence triggers, notifications, or follow-up actions already work.                                                              |
| `lib/trigger/queues.ts`, `trigger.config.ts` | Existing Trigger queues and worker discovery. New jobs should use this infrastructure rather than introducing a second hosted queue.                                                                                      |
| `ee/stripe`, existing billing endpoints      | Existing subscription and payment integration. No new paid service or billing plan is created by this implementation.                                                                                                     |

Only one imported commit was present at investigation time, so there is no earlier local implementation history to classify as unfinished work. Existing verification scripts cover video playback analytics and video processing plans; initial CI also validates Prisma, lint, TypeScript, and a production build.

## Licensing

The root application is AGPLv3. The repository's `ee/LICENSE.md` and `app/(ee)/LICENSE.md` impose Papermark's commercial production-use requirements. Development and testing modifications are permitted without a subscription; production deployment of the EE features requires the applicable agreement/subscription. Keep data-room intelligence server code within the existing EE boundary. This work does not grant production rights or remove those restrictions.

No source code from the research projects was copied into the application. No complete external project was added to the checkout. Architectural ideas were independently implemented using existing application dependencies. If future changes copy MIT source, preserve its copyright and permission notice; if they copy Apache-2.0 source, preserve required license/NOTICE material and modification notices. Review each upstream subdirectory's license rather than relying on its repository badge. Parser/model dependencies can carry separate licenses.

Relevant existing runtime dependency metadata was checked against the npm registry: `mupdf@1.27.0` is `AGPL-3.0-or-later`, `exceljs@4.4.0`, `pdf-lib@1.17.1`, and `fast-xml-parser@5.8.0` are MIT, `ai@6.0.191` is Apache-2.0, and the existing transitive `jszip@3.10.1` offers MIT or GPL-3.0-or-later. Deployment must satisfy MuPDF's AGPL terms or an appropriate separate commercial license in addition to Papermark's EE requirements. Reusing an already installed parser does not eliminate its licensing obligations. These metadata checks are a dependency inventory, not legal advice or a determination that a proprietary deployment is licensed.

## Source-code research and decisions

The two primary references selected are **PostHog** for analytics correctness and **Docling** for evidence-preserving document processing. Both supply patterns that fit the current infrastructure without adding a separate analytics product or Python/model-serving platform.

| Project and inspected commit                                                                                              | Source examined                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Findings, fitness, and decision                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [PostHog](https://github.com/PostHog/posthog/tree/e85069b35cd0f3bce57e7fd418e4a366a28ac99e), `e85069b3`                   | [Event table/schema](https://github.com/PostHog/posthog/blob/e85069b35cd0f3bce57e7fd418e4a366a28ac99e/posthog/models/event/sql.py), [capture router](https://github.com/PostHog/posthog/blob/e85069b35cd0f3bce57e7fd418e4a366a28ac99e/rust/capture/src/router.rs), [license](https://github.com/PostHog/posthog/blob/e85069b35cd0f3bce57e7fd418e4a366a28ac99e/LICENSE)                                                                                                                                                                                                   | **Selected.** Tenant-qualified event UUIDs, distinct identities, session UUIDs, and replacement/deduplication semantics provide a useful model for trustworthy engagement aggregation. Existing Tinybird remains the event store. The inspected core files are MIT; PostHog's `ee` directory has separate terms. Verified head commit: 2026-11-30.                                                                                    |
| [Docling](https://github.com/docling-project/docling/tree/01f7db4097b6050e691898d6656b537cbf627540), `01f7db40`           | [Input/conversion models](https://github.com/docling-project/docling/blob/01f7db4097b6050e691898d6656b537cbf627540/docling/datamodel/document.py), [PDF pipeline](https://github.com/docling-project/docling/blob/01f7db4097b6050e691898d6656b537cbf627540/docling/pipeline/standard_pdf_pipeline.py), [backend](https://github.com/docling-project/docling/blob/01f7db4097b6050e691898d6656b537cbf627540/docling/backend/docling_parse_backend.py), [license](https://github.com/docling-project/docling/blob/01f7db4097b6050e691898d6656b537cbf627540/LICENSE)         | **Selected.** Typed conversion results, stable input hashes, file/page limits, per-run bounded stages, explicit failure states, timeout/cancellation, and preserved document structure guide the local pipeline. The TypeScript/Trigger application should use existing parsers first; adopting Docling as a service would add Python/model-resource operations and needs a separate decision. MIT. Verified head commit: 2026-11-28. |
| [RAGFlow](https://github.com/infiniflow/ragflow/tree/70ed4c95d7eb4af7d893da7d340a4a02550a3b50), `70ed4c95`                | [Deterministic citation assembly](https://github.com/infiniflow/ragflow/blob/70ed4c95d7eb4af7d893da7d340a4a02550a3b50/internal/agentic_rag/citations.go), [tenant-scoped compilation/deduplication](https://github.com/infiniflow/ragflow/blob/70ed4c95d7eb4af7d893da7d340a4a02550a3b50/internal/ingestion/knowledge_compile/dedup.go), [manifest](https://github.com/infiniflow/ragflow/blob/70ed4c95d7eb4af7d893da7d340a4a02550a3b50/pyproject.toml)                                                                                                                   | Exact chunk IDs are resolved against known evidence rather than assigning citations through similarity guesses. Batched extraction and tenant-scoped provider resolution are useful secondary patterns. Current source has a substantial Go/native backend; introducing the complete system would duplicate retrieval, authentication, persistence, and workers. Apache-2.0. Verified head commit: 2026-11-27.                        |
| [Unstructured](https://github.com/Unstructured-IO/unstructured/tree/2653935aa783e72b89b345cf63a74324962cdd75), `2653935a` | [PDF partitioner](https://github.com/Unstructured-IO/unstructured/blob/2653935aa783e72b89b345cf63a74324962cdd75/unstructured/partition/pdf.py), [element metadata](https://github.com/Unstructured-IO/unstructured/blob/2653935aa783e72b89b345cf63a74324962cdd75/unstructured/documents/elements.py), [title chunker](https://github.com/Unstructured-IO/unstructured/blob/2653935aa783e72b89b345cf63a74324962cdd75/unstructured/chunking/title.py), [license](https://github.com/Unstructured-IO/unstructured/blob/2653935aa783e72b89b345cf63a74324962cdd75/LICENSE.md) | Page numbers, coordinates, original element lineage, and table representations reinforce the need to keep provenance during chunking. Explicit fast/OCR/high-resolution strategies are preferable to silently treating unreadable scanned PDFs as empty text. Full adoption adds substantial Python/native/OCR dependencies. Apache-2.0. Verified head commit: 2026-11-24.                                                            |
| [LlamaIndex](https://github.com/run-llama/llama_index/tree/40d4f79eb9d8f68430692d0cc156483ca2d7f4f6), `40d4f79e`          | [Ingestion pipeline](https://github.com/run-llama/llama_index/blob/40d4f79eb9d8f68430692d0cc156483ca2d7f4f6/llama-index-core/llama_index/core/ingestion/pipeline.py), [cache](https://github.com/run-llama/llama_index/blob/40d4f79eb9d8f68430692d0cc156483ca2d7f4f6/llama-index-core/llama_index/core/ingestion/cache.py), [node schema](https://github.com/run-llama/llama_index/blob/40d4f79eb9d8f68430692d0cc156483ca2d7f4f6/llama-index-core/llama_index/core/schema.py)                                                                                            | Additional independently investigated project. Its transformation cache hashes input content/metadata together with transformation configuration. Reuse this principle so parser/schema/model changes invalidate stale extraction results. Adding its framework would duplicate the existing AI SDK/Trigger stack. MIT. Verified head commit: 2026-11-26.                                                                             |

The projects have established public ecosystems and maintained source, evidenced here by recent commits and explicit tested architecture. GitHub API access was denied by the environment policy, so live star/download counts were not independently verified and are not used as quantitative selection evidence. Relevant source and license files were fetched through permitted HTTPS Git/raw-source routes with TLS verification; targeted metadata checkouts stayed under `/tmp`.

### Design rules derived from the investigation

1. Deterministic calculations own engagement and readiness scores. A model cannot invent signals, investor intentions, evidence, or score factors.
2. Anonymous sessions remain separate from verified identities. A self-reported email is not verified identity, and an aggregate viewer record must not retrospectively verify unrelated sessions.
3. Evidence identifies the team, document, immutable version, source chunk, and exact page/cell/paragraph location. Source excerpts must resolve back to the stored extraction. Outdated evidence remains historical but cannot count as current verification.
4. A potential financial discrepancy requires comparable company, reporting period, currency, unit, and definition. Different periods or currencies must not become automatic contradictions.
5. Extraction uses size/page/archive-entry/text limits and runs as bounded background work. Scanned documents without available OCR must be marked for review rather than yielding fabricated text.
6. Cache identity includes source bytes/version and pipeline configuration. A changed parser/schema/model requires reprocessing; unchanged sources can reuse verified extraction.
7. External AI processing requires explicit workspace configuration and authorization. Document text is untrusted input, cannot alter system instructions, and cannot grant tools or initiate external actions.
8. All new private API access starts with NextAuth active team membership and server-side resource ownership checks. Job workers recheck membership and room/document scope before consuming storage references or returning excerpts.
9. Important stage changes, findings resolution, and external communications remain under user control. Notification delivery needs idempotency, per-recipient cooldowns, and explicit automation approval.
10. Existing customer data and document versions are preserved. Schema changes must be additive, with migrations tested on a disposable local PostgreSQL instance.

## Implementation status

### Feature and module inventory

Deal Intelligence merges verified viewer sessions with workspace-authorized analytics. The scoring engine deduplicates events, discounts older activity, handles missing page data, and records factors and confidence. The workspace screen combines the investor pipeline, deals, notes, follow-ups, score history, insights, reports, and automation settings. Automated work refreshes the same scoring pipeline and claims notifications with a deduplication key and cooldown. Follow-up email drafts are stored for review. A manager can separately approve generic notifications to verified assigned team members or signed callbacks to a configured workspace webhook. Delivery rechecks current authorization and records the outcome. If enabled, manual JSON reports can use OpenAI to order existing evidence signals using generated descriptions without names or source text.

Due Diligence queues an audit for a data room. The worker extracts text, classifies documents, analyzes facts across the currently authorized source versions, updates the checklist, and calculates readiness. Reviewers can reclassify sources, assign and resolve findings, review specific versions, compare revisions, and export PDF or CSV. Extraction and reports retain document, version, and page, sheet, or row references where the format provides them. Document replacement invalidates affected findings and prior verification. An audit can opt in to an internal version-change notification. Workspaces can explicitly opt in to OpenAI or Google Vertex review. The worker validates provider evidence against the extracted text.

| Entry point                                                              | Contract                                                                                                                                                           |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/deal-intelligence`                                                     | Internal workspace dashboard, investor pipeline and profiles, deals, follow-ups, and analytics.                                                                    |
| `/datarooms/[id]/due-diligence`                                          | Internal audit dashboard, review controls, and exports for the selected room.                                                                                      |
| `GET /api/teams/[teamId]/deal-intelligence`                              | Scoped dashboard payload.                                                                                                                                          |
| `POST /api/teams/[teamId]/deal-intelligence`                             | Refresh the snapshot, change deal and investor records, record notes and follow-ups, configure automation, and generate a report.                                  |
| `GET /api/teams/[teamId]/datarooms/[id]/due-diligence`                   | Selected or latest audit with document status, checklist, findings, comparisons, and review history.                                                               |
| `POST /api/teams/[teamId]/datarooms/[id]/due-diligence`                  | Start, retry, cancel, or delete an audit. Change checklist and findings, classifications, version comparisons, or per-audit processing settings.                   |
| `GET /api/teams/[teamId]/datarooms/[id]/due-diligence/report?format=pdf` | Download an authorized audit report. `format=csv` selects spreadsheet-safe output.                                                                                 |
| `GET /api/cron/deal-intelligence`                                        | Refresh analytics for enabled workspaces and publish scheduled internal reports. Requires the scheduler bearer secret. Follow `nextCursor` for successive batches. |

Feature modules remain under `ee/features/deal-intelligence`, `ee/features/due-diligence`, and `ee/features/intelligence`. The page routes and navigation reuse the existing application shell.

### Database changes

`prisma/schema/intelligence.prisma` adds the following internal records. Migration `20261130010000_add_deal_intelligence_and_due_diligence` creates 15 tables, 31 indexes, and 29 foreign keys in a PostgreSQL transaction. The follow-up migration `20261130011000_add_audit_finding_review_metadata` adds review metadata, records the versions examined by a reviewer, and strengthens optional follow-up and notification foreign keys to include the workspace. Changes are confined to the new intelligence tables.

| Records                                   | Purpose                                                                                                                                      |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `DealIntelligenceSettings`                | Team-owned weights, configurable stages, and feature preferences.                                                                            |
| `Deal`, `DealInvestor`, `DealParticipant` | Internal deals, viewer-linked investor records, and deal participation. Composite deal/investor tenant keys reject cross-team participation. |
| `InvestorNote`, `FollowUpTask`            | Private notes and follow-ups, kept separate from the externally visible request-list task system.                                            |
| `EngagementScoreSnapshot`                 | Historical score, confidence, factors, and unique investor/input fingerprint.                                                                |
| `IntelligenceNotification`                | Internal notification with a team-scoped unique deduplication key.                                                                           |
| `DueDiligenceAudit`                       | Audit lifecycle, cancellation flag, processing lease/heartbeat, retry attempts, settings, source baseline, and readiness result.             |
| `AuditDocument`                           | Version-specific local extraction, classification, facts, hash, status, and attempts.                                                        |
| `AuditChecklistItem`                      | Required/weighted checklist item, source matches, reviewed versions, assignment, deadline, and authorized exclusion state.                   |
| `AuditFinding`, `AuditComparison`         | Evidence, source versions, confidence, certainty, recommended review, stale/review state, and version-comparison results.                    |
| `IntelligenceReviewDecision`              | Actor, action, reason, and time retained for review provenance.                                                                              |
| `IntelligenceRateLimit`                   | Database-backed rate-limit counters shared across web/worker replicas.                                                                       |

Team-owned descendants use composite audit/investor keys where defined. Existing document/room ownership, optional viewer/deal references, and assignee membership also require application checks; foreign keys alone do not authorize access. Version and actor identifiers intentionally retain historical provenance after source/user deletion, so every evidence download or excerpt response must recheck current access.

The full 93-model Prisma schema passed the official Prisma `getDMMF` WASM validator. SQL generation used that validated datamodel, Prisma scalar/default conventions, and declared index/relation names; no native-engine checksum or TLS check was disabled.

### Security and data handling

Internal findings, notes, follow-up assignments, and provider context must never be returned through public viewer/session APIs. Every nested ID must be constrained to its parent team and room, including documents referenced by evidence or version comparisons. A team membership check alone does not prove a document belongs to that team.

Findings are review assistance, not proof of authenticity or a substitute for professional legal/financial review. Engagement is observed document activity, not evidence of investment intent. Human overrides and corrections should retain actor/time/reason history. Deleting a source or excluding a required checklist item must not silently improve readiness.

## Installation and local development

Run the commands from the repository checkout. Keep local credentials in environment settings or ignored files.

```sh
cd /workspace/docusend-papermaker
export NPM_CONFIG_CACHE=/workspace/.cache/npm
export XDG_CACHE_HOME=/workspace/.cache
export NEXT_TELEMETRY_DISABLED=1
npm ci --no-audit --no-fund
docker compose -f docker-compose.local.yml up -d --wait db
```

Set local PostgreSQL URLs using the repository's documented `papermark` database. Prisma also requires `POSTGRES_PRISMA_SHADOW_URL`; use a separate local shadow database. Generate a local `NEXTAUTH_SECRET`. Configure `NEXT_PUBLIC_APP_BASE_HOST=localhost`, `NEXT_PUBLIC_WEBHOOK_BASE_HOST=webhooks.localhost`, `NEXTAUTH_URL`, and `NEXT_PUBLIC_BASE_URL` consistently. Existing local files and injected variables take precedence; never commit them.

```sh
node --env-file-if-exists=.env --env-file-if-exists=.env.local node_modules/prisma/build/index.js validate
node --env-file-if-exists=.env --env-file-if-exists=.env.local node_modules/prisma/build/index.js migrate deploy
npm run dev -- --hostname 0.0.0.0
```

In a second shell, run `npm run worker:due-diligence` to process locally queued audits. The worker uses the application's configured database and storage adapter. With `TRIGGER_SECRET_KEY` set, the app submits to the deployed `process-due-diligence-audit` Trigger task. Use one processing mode per environment.

For internal readiness checks, `/api/health` must return `status: ok` after executing a Prisma database query. `/login` must render, and unauthenticated `/dashboard` must redirect to login. Do not confuse an open port with functional readiness.

### Environment and external services

| Configuration                                                                          | Purpose                                                                                                                                                       |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POSTGRES_PRISMA_URL`, `POSTGRES_PRISMA_URL_NON_POOLING`, `POSTGRES_PRISMA_SHADOW_URL` | Application database, direct migrations, and a separate development shadow database.                                                                          |
| `NEXTAUTH_SECRET`, `NEXTAUTH_URL`, public app/base/webhook host settings               | Existing authentication and route configuration.                                                                                                              |
| `TINYBIRD_TOKEN`, optional `TINYBIRD_BASE_URL`                                         | Analytics reads. Deploy `lib/tinybird/endpoints/get_deal_engagement_events.pipe` for page signals.                                                            |
| Existing S3 settings or `BLOB_READ_WRITE_TOKEN`                                        | Authorized access to originals. The token is required for private Vercel Blob objects.                                                                        |
| Existing Resend/OAuth/Hanko and Redis settings                                         | Real authentication and email integration. Local CI placeholders only support compilation.                                                                    |
| `TRIGGER_SECRET_KEY`, `TRIGGER_API_URL`                                                | Existing background worker deployment/execution.                                                                                                              |
| `OPENAI_API_KEY` or `GOOGLE_VERTEX_API_KEY`                                            | Optional audit provider. An administrator or manager must approve use on that audit.                                                                          |
| `DUE_DILIGENCE_LOCAL_OCR=1`                                                            | Optional local English OCR for up to five blank PDF pages. Install Tesseract and English language data on the audit worker. OCR output requires human review. |
| `DEAL_INTELLIGENCE_EMAIL_FROM`, `RESEND_API_KEY`                                       | Optional approved internal email automation. Use a verified sender.                                                                                           |
| `QSTASH_TOKEN`                                                                         | Optional delivery of approved callbacks to an existing workspace webhook.                                                                                     |
| `DEAL_INTELLIGENCE_AI_MODEL`                                                           | Optional model override for manual report ranking, which also requires `OPENAI_API_KEY` and workspace approval.                                               |
| `CRON_SECRET`                                                                          | Bearer credential for the Deal Intelligence scheduler endpoint.                                                                                               |

Default audit analysis runs locally. Provider requests use only the configured audit's bounded input and return evidence for validation before storing AI-assisted facts. Keep credentials out of test fixtures. Deploy the Trigger.dev tasks for hourly deal refresh and audit recovery every five minutes. For an external scheduler using the authenticated cron route, process continuation cursors when the workspace count exceeds one batch.

## Initial validation record

Initial environment validation before feature implementation established Node 24.22.3/npm 11, Docker/Compose, PostgreSQL 16.14, a successful direct SQL request, local `papermark` and `papermark_shadow` databases, and working GitHub read access. The existing `playback.verify.ts` and `processing-plan.verify.ts` scripts passed using an isolated `tsx` installation.

Full `npm ci` returned HTTP 403 for `cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`. Prisma's native engines also could not be downloaded. The saved environment draft includes `cdn.sheetjs.com`, `binaries.prisma.sh`, `fonts.googleapis.com`, and `fonts.gstatic.com` for review. The running network policy has not applied those additions. Feature checks used a separate validation installation with the inaccessible XLSX dependency omitted. Repository dependency declarations and lockfile were used unchanged for the application installation contract.

`npm run test:intelligence` passed 80 tests with the validation installation. Coverage includes verified identity, score inputs and event deduplication, permission and tenant checks through route handlers with mocked dependencies, document and source-version scoping, malicious or malformed model output, CSV/DOCX/XLSX/PDF extraction, reconciliation, and PDF/CSV reports. The ingestion tests use the feature's existing ExcelJS parser for XLSX, so they do not depend on the missing SheetJS archive.

A PostgreSQL integration test also passed on a migrated disposable database using the npm-distributed Prisma WASM engine and PostgreSQL driver adapter. It ran the audit worker with an intercepted fixture-only storage response, checked two source citations and the CSV inventory, and exercised document replacement, version comparison, reprocessing, and the linked deal. It verified viewer identity separation, score deduplication, deal participants, and private notes. CI runs the same fixture against its standard Prisma client.

Whole-repository lint completed with warnings. Feature lint passed. The production build stopped at the Google Fonts fetch for Inter and existing imports whose source files are absent from the standalone checkout. The compiler reported missing request list and redaction modules and the Stripe currency module. These import references and absent targets are present in the original `e40beac` checkout. A separate baseline TypeScript run reproduced existing type errors with the same validation dependencies. Comparing distinct diagnostic messages by path with line numbers removed showed no new diagnostics. Next.js started locally, but its health check failed because the type-only client lacked the native runtime. Authenticated browser navigation, application startup with the standard Prisma client, live storage, live Tinybird and AI providers, and deployed scheduled jobs remain unverified.

Subsequent migration validation passed on a newly created disposable PostgreSQL 16.14 database:

- All 135 SQL migrations applied, including 133 pre-existing files and both feature migrations.
- The migration result matched the Prisma schema for all 15 intelligence models, including 158 columns and 29 foreign keys.
- `prisma/tests/intelligence.sql` checked finding defaults, empty checklist version anchors, optional same-team relationships, rejected cross-team assignments, unique score fingerprints, and audit cascades that preserve the room. Its fixtures were rolled back.
- An upgrade from the first feature migration preserved pre-existing finding evidence and checklist entries while adding the new defaults.
- Earlier testing removed and reapplied only the 15 newly created tables in a disposable database, preserving the baseline test team rows.

The CI workflow runs on pull requests and main pushes. It provisions PostgreSQL 16, creates a shadow database, runs Prisma migration and status commands, and checks constraints with the SQL regression test. It runs `npm run test:intelligence`, the PostgreSQL fixture `npm run test:intelligence:db` (with `INTELLIGENCE_DB_TEST=1` on a disposable database), the existing verification scripts, lint, TypeScript, and the build. The dependency review job checks new high and critical findings on pull requests. GitHub Actions itself has not run in this session.

## Deployment and remaining work

Production rollout requires a working application build, authenticated browser validation, live storage and analytics, and any enabled external provider tests. Local parser tests and database checks do not exercise those integrations.

- Validate the complete feature implementation and additive migrations on a disposable database, then back up and migrate the target database without resets.
- Verify tenant isolation, revoked membership behavior, document-version invalidation, report access, and background-job authorization against the deployed runtime.
- Deploy any new Tinybird query and Trigger worker through the existing documented infrastructure.
- Configure actual provider/storage/email/analytics credentials securely and authorize external AI content processing per workspace. Test those integrations rather than relying on compilation placeholders.
- Confirm the Papermark EE production license requirement and third-party dependency license obligations.
- OCR is optional and bounded. Images outside scanned PDFs, password-protected documents, and complex layouts may require separate processing.
- An audit creates internal request drafts. Room managers can separately create an assigned viewer request in the restored Request List.
- Investor outreach remains a draft for human review. External automation covers approved internal reminders and callbacks.
- Audit exports are PDF and CSV. CSV preserves Unicode that the built-in PDF font cannot represent.
- Retention currently supports explicit audit deletion. Configure your production retention policy before storing customer documents.
- Check import budgets and queue latency against the target deployment. Run the scheduler and worker with the intended production timeout and batching settings.

## Standalone checkout repairs

The follow-up repairs restore the missing modules needed to compile the standalone checkout. They include branding and room analytics, assigned Request Lists, confidential-view controls, team token and billing helpers, and conversation and document conversion entry points. PDF redaction can show existing jobs and their status. This checkout still has no redaction processing engine.

Inter is packaged with the application using the locked Fontsource dependency. The repository uses its existing ExcelJS dependency for XLSX and CSV spreadsheet imports and indexing. Convert legacy XLS files to XLSX or CSV before importing them. Builds initialize optional OpenAI, Slack, and passkey integrations only when configured or needed.

The locked package installation succeeded with lifecycle scripts skipped. The native Prisma engine host still returns HTTP 403 in the cloud environment, so normal Prisma generation and migration tooling need access to `binaries.prisma.sh`. Local validation uses the npm-distributed Prisma WASM engine and PostgreSQL adapter against a disposable database. The application's standard Prisma configuration remains in place for deployment.

The source type check and lint passed. The production Next.js build and server smoke test passed using the local WASM Prisma adapter. The health route executed a PostgreSQL query, the login and authentication provider routes responded, and unauthenticated requests to the dashboard and private intelligence APIs were redirected or rejected as appropriate. The 80 intelligence tests, PostgreSQL integration fixture, and 17 focused repair tests passed. External S3, Slack, email, Stripe, and Trigger jobs require configured providers. Office conversion requires LibreOffice on the worker and still needs a live run with representative files.
