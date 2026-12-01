import assert from "node:assert/strict";
import test from "node:test";

import {
  canUseRestrictedToken,
  userBoundTokenRevocationWhere,
} from "./restricted-tokens";

const token = {
  userId: "user-1",
  teamId: "team-1",
  subjectType: "user",
  mode: "live",
  expires: null,
};

test("only live, unexpired tokens with an eligible subject can be used", async (t) => {
  const lookup = t.mock.fn(async (_teamId: string, _userId: string) => ({
    role: "MEMBER",
    status: "ACTIVE",
    blockedAt: null,
  }));
  assert.equal(
    await canUseRestrictedToken({ ...token, expires: new Date(0) }, lookup),
    false,
  );
  assert.equal(
    await canUseRestrictedToken({ ...token, mode: "test" }, lookup),
    false,
  );
  assert.equal(
    await canUseRestrictedToken({ ...token, subjectType: "machine" }, lookup),
    true,
  );
  assert.equal(lookup.mock.callCount(), 0);
  assert.equal(await canUseRestrictedToken(token, lookup), true);
  assert.deepEqual(lookup.mock.calls[0].arguments, [
    token.teamId,
    token.userId,
  ]);
  assert.equal(await canUseRestrictedToken(token, async () => null), false);
  assert.equal(
    await canUseRestrictedToken(token, async () => ({
      role: "DATAROOM_MEMBER",
      status: "ACTIVE",
      blockedAt: null,
    })),
    false,
  );
});

test("teammate revocation leaves machine credentials intact in the same team", () => {
  assert.deepEqual(userBoundTokenRevocationWhere(token.userId, token.teamId), {
    teamId: "team-1",
    userId: "user-1",
    subjectType: { not: "machine" },
  });
});
