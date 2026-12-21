import { POST as advanceDealRoom } from "@/app/api/v2/deal-rooms/[slug]/advance/route";
import {
  GET as checkCheckoutAccess,
  POST as startCheckout,
} from "@/app/api/v2/paywall/checkout/route";
import { GET as readUsage } from "@/app/api/v2/teams/[teamId]/billing/usage/route";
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
