export const siteUrl = (
  process.env.NEXT_PUBLIC_BASE_URL?.trim() || "http://localhost:3000"
).replace(/\/+$/, "");

export const marketingUrl =
  process.env.NEXT_PUBLIC_MARKETING_URL?.trim().replace(/\/+$/, "") || siteUrl;

export const defaultLinkHost = new URL(marketingUrl).host;

export const apiDocsUrl =
  process.env.NEXT_PUBLIC_API_DOCS_URL?.trim() || `${siteUrl}/docs/api`;

export const supportEmail = process.env.NEXT_PUBLIC_SUPPORT_EMAIL?.trim();

export const supportUrl = supportEmail
  ? `mailto:${supportEmail}`
  : "https://github.com/BarunIj/docusend-papermaker/issues";
