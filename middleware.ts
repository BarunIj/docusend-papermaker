import { NextFetchEvent, NextRequest, NextResponse } from "next/server";

import AppMiddleware from "@/lib/middleware/app";
import DomainMiddleware from "@/lib/middleware/domain";

import { BLOCKED_PATHNAMES } from "./lib/constants";
import IncomingWebhookMiddleware, {
  isWebhookPath,
} from "./lib/middleware/incoming-webhooks";
import PostHogMiddleware from "./lib/middleware/posthog";
import { apiDocsUrl } from "./lib/site-url";

function isCustomDomain(hostname: string) {
  const appHosts = [
    process.env.NEXT_PUBLIC_APP_BASE_HOST,
    process.env.NEXT_PUBLIC_MCP_BASE_HOST,
    process.env.VERCEL_URL,
    process.env.VERCEL_BRANCH_URL,
    process.env.VERCEL_PROJECT_PRODUCTION_URL,
    ...[
      process.env.NEXT_PUBLIC_BASE_URL,
      process.env.NEXT_PUBLIC_MARKETING_URL,
      process.env.NEXTAUTH_URL,
    ].map((url) => {
      try {
        return url ? new URL(url).hostname : undefined;
      } catch {
        return undefined;
      }
    }),
  ];

  return (
    hostname !== "localhost" &&
    hostname !== "127.0.0.1" &&
    hostname !== "[::1]" &&
    !appHosts.some((host) => host?.trim().toLowerCase() === hostname)
  );
}

export const config = {
  matcher: [
    /*
     * Match all paths except for:
     * 1. /api/ routes
     * 2. /_next/ (Next.js internals)
     * 3. /_static (inside /public)
     * 4. /_vercel (Vercel internals)
     * 5. /favicon.ico, /sitemap.xml, /robots.txt (static files)
     * 6. /mcp and /mcp/ (remote MCP endpoint — does its own Bearer-token
     *    auth and returns 401; must not be bounced to /login. End-anchored
     *    so it matches only that exact path, not /mcp-oauth/*.)
     */
    "/((?!api/|oauth/|mcp/?$|\\.well-known/|_next/|_static|vendor|_icons|_vercel|favicon.ico|sitemap.xml|robots.txt).*)",
  ],
};

export default async function middleware(req: NextRequest, ev: NextFetchEvent) {
  const path = req.nextUrl.pathname;
  const host = req.headers.get("host");

  const requestHostname =
    host?.trim().toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "") ??
    req.nextUrl.hostname;

  // The configured API host serves only the public v1 surface.
  const apiHost = process.env.NEXT_PUBLIC_API_BASE_HOST?.toLowerCase().trim();
  if (apiHost && requestHostname === apiHost) {
    if (path === "/v1" || path.startsWith("/v1/") || path === "/openapi.json") {
      return NextResponse.next();
    }
    if (path === "/") {
      return NextResponse.redirect(new URL(apiDocsUrl, req.url), 302);
    }
    return new NextResponse(null, { status: 404 });
  }

  if (path === "/ingest" || path.startsWith("/ingest/")) {
    return PostHogMiddleware(req);
  }

  // Handle incoming webhooks
  if (isWebhookPath(requestHostname)) {
    return IncomingWebhookMiddleware(req);
  }

  // For custom domains, we need to handle them differently
  if (isCustomDomain(requestHostname)) {
    return DomainMiddleware(req);
  }

  // Handle standard app paths
  if (
    path !== "/roast" &&
    path !== "/roast/" &&
    !path.startsWith("/view/") &&
    !path.startsWith("/verify") &&
    !path.startsWith("/unsubscribe") &&
    !path.startsWith("/notification-preferences") &&
    !path.startsWith("/auth/email")
  ) {
    return AppMiddleware(req);
  }

  // Check for blocked pathnames in view routes
  if (
    path.startsWith("/view/") &&
    (BLOCKED_PATHNAMES.some((blockedPath) => path.includes(blockedPath)) ||
      path.includes("."))
  ) {
    const url = req.nextUrl.clone();
    url.pathname = "/404";
    return NextResponse.rewrite(url, { status: 404 });
  }

  return NextResponse.next();
}
