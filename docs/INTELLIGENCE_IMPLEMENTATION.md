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

The sections below are updated during implementation. A source file existing is not evidence that its complete end-to-end workflow passed. Pending integration and validation must remain explicit.

### Feature and module inventory

Implementation is in progress. The new modules are being built under `ee/features/deal-intelligence` and `ee/features/due-diligence` to preserve the existing commercial boundary. The final inventory, database entities, API contracts, and UI routes will be recorded here after integration.

### Database changes

`prisma/schema/intelligence.prisma` adds the following internal records. Migration `20261130010000_add_deal_intelligence_and_due_diligence` creates 15 tables, 31 indexes, and 29 foreign keys in a PostgreSQL transaction. It does not alter, drop, or rewrite existing customer tables.

| Records                                   | Purpose                                                                                                                                      |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `DealIntelligenceSettings`                | Team-owned weights, configurable stages, and feature preferences.                                                                            |
| `Deal`, `DealInvestor`, `DealParticipant` | Internal deals, viewer-linked investor records, and deal participation. Composite deal/investor tenant keys reject cross-team participation. |
| `InvestorNote`, `FollowUpTask`            | Private notes and follow-ups, kept separate from the externally visible request-list task system.                                            |
| `EngagementScoreSnapshot`                 | Historical score, confidence, factors, and unique investor/input fingerprint.                                                                |
| `IntelligenceNotification`                | Internal notification with a team-scoped unique deduplication key.                                                                           |
| `DueDiligenceAudit`                       | Audit lifecycle, cancellation flag, processing lease/heartbeat, retry attempts, settings, source baseline, and readiness result.             |
| `AuditDocument`                           | Version-specific local extraction, classification, facts, hash, status, and attempts.                                                        |
| `AuditChecklistItem`                      | Required/weighted checklist item, source matches, reviewer assignment, deadline, and authorized exclusion state.                             |
| `AuditFinding`, `AuditComparison`         | Evidence-backed findings, source version identities, stale/review state, and version-comparison results.                                     |
| `IntelligenceReviewDecision`              | Actor, action, reason, and time retained for review provenance.                                                                              |
| `IntelligenceRateLimit`                   | Database-backed rate-limit counters shared across web/worker replicas.                                                                       |

Team-owned descendants use composite audit/investor keys where defined. Existing document/room ownership, optional viewer/deal references, and assignee membership also require application checks; foreign keys alone do not authorize access. Version and actor identifiers intentionally retain historical provenance after source/user deletion, so every evidence download or excerpt response must recheck current access.

The full 93-model Prisma schema passed the official Prisma `getDMMF` WASM validator. SQL generation used that validated datamodel, Prisma scalar/default conventions, and declared index/relation names; no native-engine checksum or TLS check was disabled.

### Security and data handling

Internal findings, notes, follow-up assignments, and provider context must never be returned through public viewer/session APIs. Every nested ID must be constrained to its parent team and room, including documents referenced by evidence or version comparisons. A team membership check alone does not prove a document belongs to that team.

Findings are review assistance, not proof of authenticity or a substitute for professional legal/financial review. Engagement is observed document activity, not evidence of investment intent. Human overrides and corrections should retain actor/time/reason history. Deleting a source or excluding a required checklist item must not silently improve readiness.

## Installation and local development

Use the existing isolated checkout; do not create a Git worktree unless requested. Preserve unrelated local changes and credentials.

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

For internal readiness checks, `/api/health` must return `status: ok` after executing a Prisma database query. `/login` must render, and unauthenticated `/dashboard` must redirect to login. Do not confuse an open port with functional readiness.

### Environment and external services

| Configuration                                                                          | Purpose                                                                                            |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `POSTGRES_PRISMA_URL`, `POSTGRES_PRISMA_URL_NON_POOLING`, `POSTGRES_PRISMA_SHADOW_URL` | Application database, direct migrations, and a separate development shadow database.               |
| `NEXTAUTH_SECRET`, `NEXTAUTH_URL`, public app/base/webhook host settings               | Existing authentication and route configuration.                                                   |
| `TINYBIRD_TOKEN`, optional `TINYBIRD_BASE_URL`                                         | Existing analytics reads/publication; page-level intelligence needs its deployed scoped query.     |
| Existing S3 or Blob settings                                                           | Authorized access to document originals; use repository-supported storage adapters.                |
| Existing Resend/OAuth/Hanko and Redis settings                                         | Real authentication and email integration. Local CI placeholders only support compilation.         |
| `TRIGGER_SECRET_KEY`, `TRIGGER_API_URL`                                                | Existing background worker deployment/execution.                                                   |
| Existing OpenAI/Vertex variables                                                       | Provider credentials; separate workspace authorization must allow confidential content processing. |

New feature-specific settings are documented here after the actual provider, API, and worker contracts stabilize. No API key, credential value, production customer content, or paid infrastructure is created by this work.

## Validation record

Initial environment validation before feature implementation established Node 24.22.3/npm 11, Docker/Compose, PostgreSQL 16.14, a successful direct SQL request, local `papermark` and `papermark_shadow` databases, and working GitHub read access. The existing `playback.verify.ts` and `processing-plan.verify.ts` scripts passed using an isolated `tsx` installation.

At that point, full `npm ci` was blocked by HTTP 403 for `cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`. Required draft domain additions were saved for `cdn.sheetjs.com`, `binaries.prisma.sh`, `fonts.googleapis.com`, and `fonts.gstatic.com`; saving the draft did not prove the running policy changed. Prisma migrations, full-app startup, lint, TypeScript, and build remained unverified. This is an environment blocker, not evidence of a repository defect.

Feature test results, migration checks, permissions integration tests, and final build outcomes are pending and will replace this provisional record only after those commands execute.

Subsequent migration validation passed on a newly created disposable PostgreSQL 16.14 database:

- All 133 pre-existing migration SQL files applied in order without errors.
- The new migration applied successfully and created all 15 new tables.
- A cross-team deal-participant insert failed its composite foreign key as expected.
- A repeated investor score fingerprint failed its unique constraint as expected.
- Dropping only the new intelligence tables in that disposable database preserved pre-existing team rows; reapplying the new migration succeeded. No existing application database was reset or dropped.

The CI workflow now runs on pull requests as well as main pushes, provisions a disposable PostgreSQL 16 service, creates its development shadow database, executes `prisma migrate deploy` and `prisma migrate status`, and runs the consolidated intelligence test command alongside the original verification scripts, lint, TypeScript, and build. A separate pull-request dependency-review job rejects newly introduced high/critical vulnerability findings. These workflow changes have not been run on GitHub in this session; local results are reported separately.

## Deployment and remaining work

Before a production rollout:

- Validate the complete feature implementation and additive migrations on a disposable database, then back up and migrate the target database without resets.
- Verify tenant isolation, revoked membership behavior, document-version invalidation, report access, and background-job authorization against the deployed runtime.
- Deploy any new Tinybird query and Trigger worker through the existing documented infrastructure.
- Configure actual provider/storage/email/analytics credentials securely and authorize external AI content processing per workspace. Test those integrations rather than relying on compilation placeholders.
- Confirm the Papermark EE production license requirement and third-party dependency license obligations.
- Confirm the full test/build record, remaining limitations, and rollback plan; do not treat saved setup instructions or an environment snapshot as a deployed application.

The implementation and runtime validation are not complete while this section still contains pending integration work. Known limitations and outstanding requirements will be updated from actual results rather than assumed resolved.
