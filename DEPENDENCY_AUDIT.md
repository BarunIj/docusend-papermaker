# Dependency audit

## Package sources

DocuSend PaperMaker has zero external Git repository dependencies. The checkout
contains no Git submodules, and `package.json` and `package-lock.json` contain
no Git dependency URLs. Install the locked dependencies with `npm ci`. The
`xlsx` dependency is the upstream SheetJS 0.20.3 release tarball at
`https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`. npm checks it against
the integrity recorded in the lockfile. Standard dependencies and
`node_modules/` are installed locally from their package sources.

## Telemetry and optional integrations

| Integration | Configuration and behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PostHog     | Set `NEXT_PUBLIC_POSTHOG_KEY` to enable browser analytics, server-side API usage events, and the `/ingest` proxy. Requests to `/ingest` and its subpaths return 404 without the key. By default, the browser uses the same-origin proxy, which forwards intake and static assets to PostHog's EU endpoints. Set `NEXT_PUBLIC_POSTHOG_HOST` to an absolute intake URL to direct the browser and server-side capture there. Public Next.js variables are embedded when the app is built. |
| Axiom       | API usage events are sent only when `AXIOM_TOKEN` and `AXIOM_DATASET` are both set. `AXIOM_EDGE` optionally selects an ingestion region.                                                                                                                                                                                                                                                                                                                                               |
| Tinybird    | Configure `TINYBIRD_TOKEN` and deploy the project's data sources and endpoints to use document analytics.                                                                                                                                                                                                                                                                                                                                                                              |
| Hanko       | Set `HANKO_API_KEY` and `NEXT_PUBLIC_HANKO_TENANT_ID` to enable passkey authentication.                                                                                                                                                                                                                                                                                                                                                                                                |
| Trigger.dev | Configure `TRIGGER_SECRET_KEY` for background tasks and `TRIGGER_API_URL` if using a custom endpoint. Features that submit these tasks require a configured project.                                                                                                                                                                                                                                                                                                                   |
| Resend      | Set `RESEND_API_KEY` and a verified `RESEND_FROM_EMAIL` to send email. Optional role-specific senders include `RESEND_VERIFY_FROM_EMAIL`, `RESEND_SYSTEM_FROM_EMAIL`, and `RESEND_MARKETING_FROM_EMAIL`.                                                                                                                                                                                                                                                                               |

Unconfigured PostHog and Axiom clients send no events. API usage events can
still appear in local process logs.

## Local Docker and licensing

`Dockerfile.local` installs the locked npm dependencies with Node.js 24.
`docker-compose.local.yml` starts PostgreSQL 16 and applies the Prisma
migrations before starting Next.js. Local defaults for `POSTGRES_USER`,
`POSTGRES_PASSWORD`, and `POSTGRES_DB` are all `docusend`. See the
[README](README.md) for environment configuration and existing volumes.

The repository's [LICENSE](LICENSE) describes the AGPLv3 and commercial
license boundaries. The separate commercial terms in
[ee/LICENSE.md](ee/LICENSE.md) and [app/(ee)/LICENSE.md](<app/(ee)/LICENSE.md>)
cover their respective enterprise directories. The upstream copyright and
license notices remain in place.
