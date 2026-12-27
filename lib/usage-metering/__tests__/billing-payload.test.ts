import assert from "node:assert/strict";
import test from "node:test";

import { parseProviderWebhookPayload as parse } from "../billing-webhooks";

test("rejects malformed JSON and non-object envelopes", () => {
  assert.throws(() => parse("RAZORPAY", "{"), /valid JSON/);
  for (const input of ["[]", "null", "1"]) {
    assert.throws(() => parse("PADDLE", input), /JSON object/);
  }
});

test("normalizes Razorpay fallback fields and retirement events", () => {
  for (const event of ["expired", "halted", "revoked"]) {
    assert.deepEqual(
      parse(
        "RAZORPAY",
        JSON.stringify({
          id: "evt-razor",
          event: "subscription." + event,
          teamId: " team-test ",
          planTier: "PRO",
        }),
      ),
      {
        provider: "RAZORPAY",
        externalEventId: "evt-razor",
        eventType: "subscription." + event,
        teamId: "team-test",
        planTierApplied: "FREE",
        externalSubId: null,
      },
    );
  }
  const fallback = parse(
    "RAZORPAY",
    JSON.stringify({
      payload: {
        subscription: { entity: { id: "sub-test", plan_id: "tier-free-v2" } },
      },
      teamId: "team-test",
    }),
  );
  assert.equal(fallback.externalEventId, "sub-test");
  assert.equal(fallback.externalSubId, "sub-test");
  assert.equal(fallback.planTierApplied, "FREE");
  assert.throws(
    () => parse("RAZORPAY", '{"teamId":"  ","id":"x"}'),
    /missing required/,
  );
});

test("handles Lemon Squeezy event and plan metadata fallbacks", () => {
  const result = parse(
    "LEMON_SQUEEZY",
    JSON.stringify({
      meta: { custom_data: { team_id: "team-test" } },
      data: { id: "sub-lemon", attributes: { variant_name: "Annual Agency" } },
    }),
  );
  assert.equal(result.externalEventId, "sub-lemon");
  assert.equal(result.externalSubId, "sub-lemon");
  assert.equal(result.teamId, "team-test");
  assert.equal(result.eventType, "subscription_updated");
  assert.equal(result.planTierApplied, "AGENCY");
  assert.equal(
    parse(
      "LEMON_SQUEEZY",
      '{"id":"evt","teamId":"team-test","planTier":"other"}',
    ).planTierApplied,
    null,
  );
  assert.throws(
    () => parse("LEMON_SQUEEZY", '{"id":"evt"}'),
    /missing required/,
  );
});

test("handles Paddle alternate IDs, plan names and absent team", () => {
  const result = parse(
    "PADDLE",
    JSON.stringify({
      notification_id: "evt-paddle",
      data: {
        id: "sub-paddle",
        custom_data: { team_id: "team-test", plan_tier: "annual pro" },
      },
    }),
  );
  assert.equal(result.externalEventId, "evt-paddle");
  assert.equal(result.externalSubId, "sub-paddle");
  assert.equal(result.teamId, "team-test");
  assert.equal(result.eventType, "subscription.updated");
  assert.equal(result.planTierApplied, "PRO");
  assert.equal(
    parse("PADDLE", '{"id":"evt","teamId":"team-test"}').planTierApplied,
    null,
  );
  assert.throws(
    () => parse("PADDLE", '{"event_id":"evt","teamId":42}'),
    /missing required/,
  );
});
