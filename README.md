# DocuSend PaperMaker

DocuSend PaperMaker is a standalone fork of Papermark for secure document sharing and data rooms.

[Repository](https://github.com/BarunIj/docusend-papermaker) · [License](LICENSE) · [Dependency audit](DEPENDENCY_AUDIT.md)

## Features

- **Shareable Links:** Share your documents securely by sending a custom link.
- **Custom Branding:** Add a custom domain and your own branding.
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
- [Stripe](https://stripe.com) – Payments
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

DocuSend PaperMaker is an open-source project, and we welcome contributions from the community.

If you'd like to contribute, please fork the repository and make any changes you'd like. Pull requests are warmly welcome.

### Our Contributors ✨

<a href="https://github.com/BarunIj/docusend-papermaker/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=BarunIj/docusend-papermaker" />
</a>
