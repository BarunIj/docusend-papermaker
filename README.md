# DocuSend PaperMaker

DocuSend PaperMaker is a standalone fork of Papermark for secure document sharing and data rooms.

[Repository](https://github.com/BarunIj/docusend-papermaker) · [License](LICENSE) · [Dependency audit](DEPENDENCY_AUDIT.md)

## Features

- **Shareable Links:** Share your documents securely by sending a custom link.
- **Custom Branding:** Add a custom domain and your own branding.
- **Pitch deck and proposal reviews** at [`/roast`](http://localhost:3000/roast) give visitors page-by-page feedback before they share a PDF.
- **Analytics:** Gain insights through document tracking and soon page-by-page analytics.
- **Self-hosted, Open-source:** Host it yourself and customize it as needed.

## Tech Stack

- [Next.js](https://nextjs.org/) – Framework
- [TypeScript](https://www.typescriptlang.org/) – Language
- [Tailwind](https://tailwindcss.com/) – CSS
- [shadcn/ui](https://ui.shadcn.com) - UI Components
- [Prisma](https://prisma.io) - ORM [![Made with Prisma](https://made-with.prisma.io/dark.svg)](https://prisma.io)
- [PostgreSQL](https://www.postgresql.org/) - Database
- [NextAuth.js](https://next-auth.js.org/) – Authentication
- [Tinybird](https://tinybird.co) – Analytics
- [Resend](https://resend.com) – Email
- [Stripe](https://stripe.com) and optional [Razorpay](https://razorpay.com) subscriptions
- [Vercel](https://vercel.com/) – Hosting

## Getting Started

### Prerequisites

Use the following for local development:

- Node.js 24 or newer and npm 11
- PostgreSQL (the local Compose setup uses PostgreSQL 16)
- [AWS S3](https://aws.amazon.com/s3/) or compatible storage for documents and [Vercel Blob](https://vercel.com/storage/blob) for public assets
- [Resend](https://resend.com) (for sending emails)

On Windows, run the development commands inside WSL 2. Enable Docker Desktop's
WSL 2 engine and integration for your distribution to use Docker Compose.

### 1. Clone the repository

```shell
git clone https://github.com/BarunIj/docusend-papermaker.git
cd docusend-papermaker
```

### 2. Install npm dependencies

```shell
npm ci
```

### 3. Copy the environment variables to `.env` and change the values

```shell
cp .env.example .env
```

Set `POSTGRES_PRISMA_URL` and `POSTGRES_PRISMA_URL_NON_POOLING` to your database
connection strings. Generate a local `NEXTAUTH_SECRET` with `openssl rand -base64 32`.
Keep `NEXTAUTH_URL` and `NEXT_PUBLIC_BASE_URL` at `http://localhost:3000` for local
development. Set `NEXT_PUBLIC_WEBHOOK_BASE_HOST=webhooks.localhost`. Configure an
authentication provider and the storage credentials you intend to use. Document
uploads use `NEXT_PUBLIC_UPLOAD_TRANSPORT=s3` with an S3 or S3-compatible
provider. Set `NEXT_PRIVATE_UPLOAD_DISTRIBUTION_HOST` to the storage hostname
when configured.

#### Protected downloads

For links with downloads and screenshot protection or a watermark, generate
a separate server secret with `openssl rand -hex 32`. Set `INTERNAL_API_KEY` on
the app and annotation service. Keep it out of client variables and source control.
Set `NEXTAUTH_URL` to the app's HTTPS origin (HTTP works on localhost). Set
`NEXT_PRIVATE_UPLOAD_DISTRIBUTION_HOST` to the exact hostname of the signed
file URLs, for example `files.example.com`. Use
`NEXT_PRIVATE_UPLOAD_DISTRIBUTION_HOST_US` for a second US hostname. Use the
final HTTPS host directly, without a scheme, path, wildcard or redirect.

Screenshot protection hides the viewer on focus loss and adds the viewer IP
and UTC view time. Configure the trusted proxy to replace incoming forwarding
headers. Browser controls deter copying but cannot prevent external capture.
Protected PDFs and images download as stamped PDFs. Other file types retain
their original format. Folder and room archives require the existing Trigger.dev
worker and ZIP Lambda with PDF and image watermark support.

After deploying, test a protected PDF and image and inspect the resulting PDFs
for the stamp. Repeat with a folder download. A failed render should leave the
download count unchanged. Run the local checks with `npm run verify:protection`.

### 4. Initialize the database

```shell
npm run dev:prisma
```

### 5. Run the dev server

```shell
npm run dev
```

### 6. Open the app in your browser

Visit [http://localhost:3000](http://localhost:3000) in your browser.

### Public pitch deck and proposal reviewer

Open [`/roast`](http://localhost:3000/roast) or follow the free review link on the login page. Choose a pitch deck or proposal and select an unlocked PDF of up to 20 MB and 20 pages. No account is required to review it.

The browser renders each page locally. When the visitor requests feedback, the app sends JPEG previews to OpenAI through the Vercel AI SDK with response storage disabled. The reviewer does not save the PDF or feedback in the database. Keep the review tab open during sign-in. **Create trackable link** uploads the original PDF to the selected workspace using the existing S3 upload and document APIs. Only the PDF is shared.

Set `NEXT_PUBLIC_UPLOAD_TRANSPORT=s3` before building the app. Configure the bucket, region and credentials in the storage section of `.env`. If you copied an older example with `vercel`, change the value and rebuild. Visitors can still review a PDF when sharing is unavailable.

If the workspace fails to load, use **Retry**. If no workspace appears, open **Documents** in a new tab to set up your workspace, then return and select **Check again**. Keep the original tab open to preserve your review and PDF.

Set `OPENAI_API_KEY` with access to `gpt-4.1-mini`, plus `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` for shared rate limiting. The public endpoint allows three reviews per IP per hour and 100 per deployment per day. Configure your reverse proxy to overwrite client IP headers. Missing credentials or an unavailable limiter prevent AI calls.

Run `node --import tsx --test lib/roast/review.verify.ts` to test validation, provider responses, rate limits and link creation without external credentials.

### Run with Docker Compose

Copy `.env.example` to `.env` and configure the application as above. Compose
starts PostgreSQL and gives the application its container-local database URLs.

```shell
docker compose -f docker-compose.local.yml up --build
```

Open [http://localhost:3000](http://localhost:3000) after the application starts.
Configure credentials for email, document storage, and other services in `.env`
before using the corresponding features.

To run Next.js on the host with only PostgreSQL in Docker, start it with
`docker compose -f docker-compose.local.yml up -d --wait db` and use
`postgresql://docusend:docusend@localhost:5432/docusend` for both Prisma
connection settings. Override `POSTGRES_USER`, `POSTGRES_PASSWORD`, and
`POSTGRES_DB` in the Compose environment as needed. Use URL-safe credentials
for the Compose-generated Prisma URLs. PostgreSQL applies these settings only
when initializing a fresh volume. For an existing local volume, keep its
original values or migrate its roles and database before switching.

## NDA certificates and client uploads

Run `npm exec -- prisma migrate deploy` before rolling out the app. Set a
private `CLICKWRAP_SIGNING_KEY` on every server. Generate one with
`openssl rand -hex 32`. Deployments without a dedicated key use
`NEXTAUTH_SECRET`. Keep all signing keys in server-side secret storage.

Enable **Require NDA before viewing** and select the agreement on a link.
The server saves the acceptance and its PDF in the same database write as
the visit. A change to the title or terms requires a fresh acceptance.
Configure the trusted proxy to overwrite forwarding headers. Missing or
invalid IPs appear as unavailable in the PDF and as null in its evidence.

An authorized team member can download the PDF from Agreement Responses.
Room members see only responses tied to their assigned rooms. Each PDF
contains the exact UTF-8 terms in `acceptance.json` with an HMAC-SHA256
signature. The download endpoint verifies the stored PDF bytes and record
identifiers for new receipts. For older version 1 receipts it can verify
only the attached evidence. These checks use a server secret and provide
no public-key signature for a PDF reader to validate.

When rotating keys, put the old key in `CLICKWRAP_PREVIOUS_KEYS` as a JSON
array of strings and set the new active key. Include the old
`NEXTAUTH_SECRET` if it signed existing receipts. Keep historical keys for
as long as their receipts are needed. Test an old and a new download after
rotation. HTTP 409 indicates that verification failed. Check the key history
and restore damaged records from a trusted backup.

For KYC, tax or onboarding uploads, enable the room's Request List, create
an upload request for the client's email and share its request link. This
requires an active email-verified room link and S3 storage. Confirm the
upload appears against the assigned task with the intended client account.

Run `npm run verify:nda` for the certificate and request-link tests. To test
permissions and upload finalization, point the Prisma URLs at a migrated
local PostgreSQL database ending in `_test` and run `npm run verify:nda:db`.
This test uses fixture storage and authentication.

## First link and workspace usage

Sign in and open `/welcome`. Drop a PDF or choose it from your device. The
app validates the PDF and creates the document and email-gated link together.
Copy the link, then open **View analytics** to manage access and see visits.
The 30-second target assumes a small PDF and a working storage connection.
The other formats and data room setup flows are still available.

Set both `NEXT_PRIVATE_UPLOAD_BUCKET` and `NEXT_PRIVATE_ARCHIVE_BUCKET`.
Allow S3 browser PUT requests from the app origin. Configure
Trigger.dev for page conversion and Tinybird for view analytics. Apply the
Prisma migrations before serving traffic. The migration installs the write
checks, so creating tables alone with `prisma db push` is insufficient.

**Settings → Billing** shows live workspace counts. **Compare plans** opens
`/settings/billing/upgrade`.

| Standard plan | Documents |     Links | Seats | Data rooms | Domains |
| ------------- | --------: | --------: | ----: | ---------: | ------: |
| Free          |        50 |        50 |     1 |          0 |       0 |
| Pro           |       300 | Unlimited |     1 |          0 |       0 |
| Agency        | Unlimited | Unlimited |     3 |        100 |       5 |

Agency uses the existing Business entitlements. Explicit team overrides take
precedence. Zero blocks creation and JSON null means unlimited. Missing values
inherit the tier. Pending, unexpired invitations reserve seats. Soft-deleted
links release capacity. Existing content stays accessible after a downgrade.
New writes, including concurrent requests and nested link creation, must fit
the destination workspace. Keep the database policy and `ee/limits/constants.ts`
in sync when changing tiers.

### Optional Razorpay checkout

1. Create separate monthly Pro and Agency plans in Razorpay test mode. Set
   `RAZORPAY_PRO_PLAN_ID` and `RAZORPAY_AGENCY_PLAN_ID` to their IDs and
   supply the corresponding server-only key ID and secret from `.env.example`.
2. Register `https://your-app.example/api/webhooks/razorpay` for all subscription
   events and `refund.processed`. Set `RAZORPAY_WEBHOOK_SECRET` to the signing secret configured there.
   Leave the five Razorpay variables empty to disable checkout.
3. As an administrator on a Free workspace, choose a plan. Review the price
   and renewal terms in the hosted checkout. Checkouts expire after 30 minutes.
   Subscriptions run for up to 120 monthly cycles. Return to **Compare plans**
   to refresh status or cancel renewal at the end of the current cycle.

The server verifies the signed webhook and retrieves the subscription from
Razorpay before granting paid access. Opening the checkout or visiting a
success URL cannot upgrade a team. Existing Stripe subscriptions stay on
Stripe. A verified full refund removes access for the refunded billing
period. Partial refunds preserve access. Set `NEXT_PUBLIC_SUPPORT_EMAIL` for assisted plan changes.

To verify limits and billing locally, follow the disposable PostgreSQL
setup in [CONTRIBUTING.md](CONTRIBUTING.md). After migrations, run
`node --import tsx --test --test-concurrency=1 ee/limits/workspace.verify.ts ee/limits/workspace-api.test.cjs`.
The tests simulate Razorpay without making live charges. The complete
`npm run verify:ci -- origin/main` run includes the first-link browser test.

## Deployment configuration

Set `NEXT_PUBLIC_BASE_URL` and `NEXTAUTH_URL` to your deployment URLs. Set
`NEXT_PUBLIC_MARKETING_URL` if you host help, terms, and privacy pages
separately. The fork uses those URLs for links. Set
`NEXT_PUBLIC_API_DOCS_URL` and `NEXT_PUBLIC_MCP_DOCS_URL` if your docs are
hosted elsewhere. Leave `NEXTAUTH_COOKIE_DOMAIN` empty for host-only session
cookies, or set it to your shared parent domain for an existing multi-host
deployment.

Set `RESEND_FROM_EMAIL` to a verified sender for email delivery. Configure
`NEXT_PUBLIC_SUPPORT_EMAIL` to advertise a support contact.

For opt-in analytics and integration settings, see [Dependency audit](DEPENDENCY_AUDIT.md).

### Buyer engagement

Open **Analytics → Buyer engagement** in a data room to see how email-verified buyers read its PDFs. The report combines time spent relative to the page's word count, page coverage, documents viewed, and return visits. PDF conversion calculates word counts locally. Older and image-only pages use a default reading time.

The report compares early exits over the last 30 days with the preceding 30 days for the same PDF version. It needs at least 20 distinct buyers in each cohort. Team administrators can approve **Export for CRM** to download buyer scores and activity. In Twenty, match contacts by email and map the **Buyer intent score** column to a numeric custom field. The report never transfers contact data automatically.

To calibrate dwell times with an on-host R38 worker, set `BUYER_ENGAGEMENT_R38_ENABLED=true`, `LOCAL_R38_PORT`, `LOCAL_R38_MODEL` and, if needed, `LOCAL_R38_API_KEY`. The worker receives only distinct word-count bands. If unavailable or outside the allowed range, the report uses the built-in reading-time estimates.

Deploy the buyer reading data source and endpoint in [the Tinybird setup guide](lib/tinybird/README.md). The report uses verified reading events collected after deployment.

### M&A readiness

Open **Readiness** inside a data room to review a live document index and see gaps in the room's due diligence checklist. Choose from the general M&A checklist and more than 50 industry templates. Edit the requirements and filename phrases, or mark items optional or not applicable. Suggested matches use filenames and folders. Confirm the current version of each document after reviewing it.

The scoring runs locally on the application server using room metadata. The downloadable Excel workbook contains the coverage summary, checklist, and current document index. It is available to authorized room members.

For optional sector matching on the same host, run an offline R38 worker that serves OpenAI-compatible chat completions. Set `READINESS_R38_ENABLED=true`, `LOCAL_R38_PORT`, `LOCAL_R38_MODEL` and, if required, `LOCAL_R38_API_KEY`. Only the loopback address is accepted. Keep the worker offline with logging disabled. Rooms with up to 200 files can use filename and checklist metadata to suggest evidence for gaps. These matches require review and never increase coverage on their own. The local rules still run when the worker is unavailable.

### Diligence Q&A

Incoming viewer conversations receive a topic and priority. Unread high-priority questions appear first in the room's Conversations inbox. Open a private question from a verified bidder and select **Draft from room PDFs** to review verbatim excerpts from PDFs available through that bidder's link. The draft searches up to eight eligible PDFs and 30 pages per PDF. Each citation opens the referenced page while that document version is current.

PDF retrieval runs on the application server. To let an OpenAI-compatible R38 gateway select from the matching excerpts, configure `DILIGENCE_QA_R38_BASE_URL`, `DILIGENCE_QA_R38_API_KEY`, and `DILIGENCE_QA_R38_MODEL`, and enable AI on the data room link. The gateway receives the question and matching excerpts. Team members review drafts before sharing them.

### AI data room briefings

1. Configure the existing AI index with `OPENAI_API_KEY`, Trigger.dev and
   `EDGE_CONFIG`. Include the team ID in `betaFeatures.ai`. Set
   `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` for room sessions
   and rate limiting. S3 also needs `INTERNAL_API_KEY` for signed downloads.
2. Enable AI agents on the team and room, choose **Index Dataroom**, then
   enable **AI agents** on the shared link. Reindex after replacing PDFs.
3. Open the shared link as a viewer and choose **Briefing**. Select a citation
   to open the PDF at its source page. **Show quotes** reveals the supporting
   excerpts. **Refresh** generates a new review.

Briefings use the current indexed PDFs the viewer can open. They exclude
viewer uploads and download-only files. Coverage shows how many eligible
files and readable pages were reviewed. Scanned pages without text need OCR.
Requests are suggested follow-ups and cannot prove that a file is missing.

The server sends page text to OpenAI with `store: false` and checks each quote
against the cited page. Summary sentences and red flags must match their
source excerpts. Check metric labels and suggested requests against the source.
A quota timeout stops the request before file reads or AI generation. Briefing
responses are private and uncached by HTTP. Limits per review are 32 MiB per
PDF, 160 MiB total, 2,000 pages and 800,000 text characters. Oversized rooms
return an error. Each view can generate three briefings and each team can
generate 30 per ten minutes.

Run the offline checks with
`node --import tsx --test ee/features/ai/lib/briefing/briefing.verify.ts`.

## Tinybird Instructions

To prepare the Tinybird database, follow these steps:

0. We use `pipenv` to manage our Python dependencies. If you don't have it installed, you can install it using the following command:
   ```sh
   pkgx pipenv
   ```
1. Download the Tinybird CLI from [here](https://www.tinybird.co/docs/cli.html) and install it on your system.
2. After authenticating with the Tinybird CLI, navigate to the `lib/tinybird` directory:
   ```sh
   cd lib/tinybird
   ```
3. Push the necessary data sources using the following command:
   ```sh
   tb push datasources/*
   tb push endpoints/get_*
   ```
4. Don't forget to set the `TINYBIRD_TOKEN` with the appropriate rights in your `.env` file.

#### Updating Tinybird

```sh
pipenv shell
## start: pkgx-specific
cd ..
cd docusend-papermaker
## end: pkgx-specific
pipenv update tinybird-cli
```

## Contributing

Start with the [mandatory implementation and testing guide](CONTRIBUTING.md) and [pinned issue #15](https://github.com/BarunIj/docusend-papermaker/issues/15). Every contributor and AI agent must map requirements to evidence, run the full checks on a disposable database and fill the [PR checklist](.github/pull_request_template.md). See [verification controls and previous defects](docs/verification.md) for examples.

### Our Contributors ✨

<a href="https://github.com/BarunIj/docusend-papermaker/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=BarunIj/docusend-papermaker" />
</a>
