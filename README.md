<div align="center">
  <h1 align="center">Papermark</h1>
  <h3>The open-source DocSend alternative.</h3>

<a target="_blank" href="https://www.producthunt.com/posts/papermark-3?utm_source=badge-top-post-badge&amp;utm_medium=badge&amp;utm_souce=badge-papermark"><img src="https://api.producthunt.com/widgets/embed-image/v1/top-post-badge.svg?post_id=411605&amp;theme=light&amp;period=daily" alt="Papermark - The open-source DocSend alternative | Product Hunt" style="width:250px;height:40px"></a>

</div>

<div align="center">
  <a href="https://www.papermark.com">papermark.com</a>
</div>

<br/>

<div align="center">
  <a href="https://github.com/mfts/papermark/stargazers"><img alt="GitHub Repo stars" src="https://img.shields.io/github/stars/mfts/papermark"></a>
  <a href="https://twitter.com/papermarkio"><img alt="Twitter Follow" src="https://img.shields.io/twitter/follow/papermarkio"></a>
  <a href="https://github.com/mfts/papermark/blob/main/LICENSE"><img alt="License" src="https://img.shields.io/badge/license-AGPLv3-purple"></a>
</div>

<br/>

Papermark is the open-source document-sharing alternative to DocSend, featuring built-in analytics and custom domains.

## Features

- **Shareable Links:** Share your documents securely by sending a custom link.
- **Custom Branding:** Add a custom domain and your own branding.
- **Analytics:** Gain insights through document tracking and soon page-by-page analytics.
- **Deal Intelligence:** Review verified viewer engagement, manage the investor pipeline, and prepare follow-ups from observed activity.
- **Due Diligence:** Run an internal data room audit, review source-linked findings and document changes, and export the review as PDF or CSV.
- **Self-hosted, Open-source:** Host it yourself and customize it as needed.

## Demo

![Papermark Welcome GIF](.github/images/papermark-welcome.gif)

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

Here's what you need to run Papermark:

- Node.js 24 or newer and npm 11
- PostgreSQL (the local Compose setup uses PostgreSQL 16)
- Blob storage (currently [AWS S3](https://aws.amazon.com/s3/) or [Vercel Blob](https://vercel.com/storage/blob))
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
connection strings. Set `POSTGRES_PRISMA_SHADOW_URL` to a separate development
database before creating migrations with Prisma. Generate a local
`NEXTAUTH_SECRET` with `openssl rand -base64 32`.
Keep `NEXTAUTH_URL` and `NEXT_PUBLIC_BASE_URL` at `http://localhost:3000` for local
development. Set `NEXT_PUBLIC_WEBHOOK_BASE_HOST=webhooks.localhost`. Configure an
authentication provider and the storage credentials you intend to use. Document
uploads use `NEXT_PUBLIC_UPLOAD_TRANSPORT=s3` with an S3 or S3-compatible
provider. Replace the alternatives on the
`NEXT_PRIVATE_UPLOAD_DISTRIBUTION_HOST` line with a single hostname, or leave the
value empty until storage is configured.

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

### Run intelligence features

After applying the migrations, start the audit worker in a second terminal with
`npm run worker:due-diligence` for local processing. Use the existing Trigger.dev
deployment for hosted jobs. Open **Deal Intelligence** in your workspace, or
choose **Due Diligence** inside a data room after attaching documents. To get
page-level engagement, deploy the Tinybird queries in the next section.

Audits can extract searchable PDF, XLSX, CSV, and DOCX files from configured
storage. External AI review is opt-in. Use `npm run test:intelligence` to run the
feature tests. See the [implementation guide](docs/INTELLIGENCE_IMPLEMENTATION.md)
for provider configuration, validation results, known limitations, and the
enterprise licensing requirements.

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
`postgresql://papermark:papermark@localhost:5432/papermark` for both Prisma
connection settings.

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

Papermark is an open-source project, and we welcome contributions from the community.

If you'd like to contribute, please fork the repository and make any changes you'd like. Pull requests are warmly welcome.

### Our Contributors ✨

<a href="https://github.com/mfts/papermark/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=mfts/papermark" />
</a>
