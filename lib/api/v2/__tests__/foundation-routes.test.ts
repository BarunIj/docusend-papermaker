import { POST as advanceDealRoom } from "@/app/api/v2/deal-rooms/[slug]/advance/route";
import {
  GET as checkCheckoutAccess,
  POST as startCheckout,
} from "@/app/api/v2/paywall/checkout/route";
import * as ownerPaywall from "@/app/api/v2/paywall/links/[linkId]/route";
import { POST as acceptPaywallEvent } from "@/app/api/v2/paywall/webhooks/[provider]/route";
import * as agencyPortal from "@/app/api/v2/teams/[teamId]/agency-portal/route";
import * as agencyWorkspaces from "@/app/api/v2/teams/[teamId]/agency-portal/workspaces/route";
import { GET as readUsage } from "@/app/api/v2/teams/[teamId]/billing/usage/route";
import * as crmConnections from "@/app/api/v2/teams/[teamId]/crm-sync/connections/route";
import * as crmWebhooks from "@/app/api/v2/teams/[teamId]/crm-sync/webhooks/route";
import {
  POST as createTeamDealRoom,
  GET as listTeamDealRooms,
} from "@/app/api/v2/teams/[teamId]/deal-rooms/route";
import { POST as createFirstLink } from "@/app/api/v2/teams/[teamId]/onboarding/first-link/route";
import assert from "node:assert/strict";
import test from "node:test";

const origin = "https://app.test";

test("deal-room advance route rejects malformed JSON before dispatch", async () => {
  const response = await advanceDealRoom(
    new Request(origin + "/api/v2/deal-rooms/sample/advance", {
      method: "POST",
      body: "{",
    }),
    { params: Promise.resolve({ slug: "sample" }) },
  );
  assert.equal(response.status, 400);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal((await response.json()).code, "INVALID_JSON");
});

test("checkout routes reject a missing link and malformed JSON", async () => {
  const url = origin + "/api/v2/paywall/checkout";
  const access = await checkCheckoutAccess(new Request(url));
  assert.equal(access.status, 400);
  assert.equal((await access.json()).error.code, "MISSING_LINK_ID");

  const checkout = await startCheckout(
    new Request(url, { method: "POST", body: "{" }),
  );
  assert.equal(checkout.status, 400);
  assert.equal((await checkout.json()).error.code, "INVALID_JSON");
});

test("team deal-room routes require a nonblank team ID", async () => {
  const url = origin + "/api/v2/teams/%20/deal-rooms";
  const context = { params: Promise.resolve({ teamId: " " }) };
  const list = await listTeamDealRooms(new Request(url), context);
  const create = await createTeamDealRoom(
    new Request(url, { method: "POST", body: "{}" }),
    context,
  );
  for (const response of [list, create]) {
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, "MISSING_TEAM_ID");
  }
});

test("usage and first-link routes require a nonblank team ID", async () => {
  const base = origin + "/api/v2/teams/%20";
  const params = { teamId: " " };
  const usage = await readUsage(new Request(base + "/billing/usage"), {
    params: Promise.resolve(params),
  });
  const firstLink = await createFirstLink(
    new Request(base + "/onboarding/first-link", {
      method: "POST",
      body: "{}",
    }),
    { params },
  );
  for (const response of [usage, firstLink]) {
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, "MISSING_TEAM_ID");
  }
});

test("owner paywall routes reject a blank link before looking it up", async () => {
  const url = origin + "/api/v2/paywall/links/%20";
  const context = { params: Promise.resolve({ linkId: " " }) };
  for (const method of ["GET", "PUT", "DELETE"] as const) {
    const response = await ownerPaywall[method](
      new Request(url, { method }),
      context,
    );
    assert.equal(response.status, 400, method);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal((await response.json()).error.code, "MISSING_LINK_ID");
  }
});

test("agency and CRM adapters reject a blank team before repository access", async () => {
  const routes = [
    ["agency-portal", "GET", agencyPortal.GET],
    ["agency-portal", "PUT", agencyPortal.PUT],
    ["agency-portal/workspaces", "GET", agencyWorkspaces.GET],
    ["agency-portal/workspaces", "POST", agencyWorkspaces.POST],
    ["crm-sync/connections", "GET", crmConnections.GET],
    ["crm-sync/connections", "POST", crmConnections.POST],
    ["crm-sync/connections", "DELETE", crmConnections.DELETE],
    ["crm-sync/webhooks", "GET", crmWebhooks.GET],
    ["crm-sync/webhooks", "POST", crmWebhooks.POST],
  ] as const;
  for (const [path, method, handler] of routes) {
    const response = await handler(
      new Request(origin + "/api/v2/teams/%20/" + path, { method }),
      { params: Promise.resolve({ teamId: " " }) },
    );
    assert.equal(response.status, 400, method + " " + path);
    const body = await response.json();
    assert.equal(
      body.code ?? body.error?.code,
      "MISSING_TEAM_ID",
      method + " " + path,
    );
  }
});

test("paywall webhook route rejects unsupported providers before opening a database connection", async () => {
  const request = new Request(origin + "/api/v2/paywall/webhooks/unsupported", {
    method: "POST",
    body: "{}",
  });
  const response = await acceptPaywallEvent(request, {
    params: Promise.resolve({ provider: "unsupported" }),
  });
  assert.equal(response.status, 400);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(
    (await response.json()).error.code,
    "UNSUPPORTED_WEBHOOK_PROVIDER",
  );
  assert.equal(request.bodyUsed, false);
});
