import assert from "node:assert/strict";
import test from "node:test";

import { hashToken } from "@/lib/api/auth/token";

import {
  type AuthDependencies,
  AuthGuardError,
  requireAuthenticatedTeamMember,
  requireTeamAuth,
  resolveSessionUserId,
  restrictedTokenLookup,
  sessionEmailLookup,
  teamMembershipLookup,
} from "../docusend-auth";

function makeDeps(overrides: Partial<AuthDependencies> = {}): AuthDependencies {
  return {
    getSessionUserId: async () => "user_1",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async (userId, teamId) => {
      if (userId === "user_1" && teamId === "team_a") {
        return { role: "ADMIN", status: "ACTIVE", blockedAt: null };
      }
      return null;
    },
    ...overrides,
  };
}

test("requireTeamAuth succeeds for active NextAuth session member with allowed role", async () => {
  const ctx = await requireTeamAuth({
    request: new Request("https://app.docusend.test/api/v2/teams/team_a/items"),
    teamId: "team_a",
    allowedRoles: ["ADMIN", "MANAGER"],
    deps: makeDeps(),
  });
  assert.deepEqual(ctx, {
    userId: "user_1",
    teamId: "team_a",
    role: "ADMIN",
    authMethod: "session",
  });
});

test("requireTeamAuth rejects anonymous requests with 401 UNAUTHENTICATED", async () => {
  await assert.rejects(
    () =>
      requireTeamAuth({
        request: new Request(
          "https://app.docusend.test/api/v2/teams/team_a/items",
        ),
        teamId: "team_a",
        deps: makeDeps({ getSessionUserId: async () => null }),
      }),
    (err: unknown) =>
      err instanceof AuthGuardError &&
      err.httpStatus === 401 &&
      err.code === "UNAUTHENTICATED",
  );
});

test("requireTeamAuth rejects spoofable identity headers with 403", async () => {
  for (const header of [
    "x-tenant-id",
    "x-actor-roles",
    "x-actor-permissions",
    "x-actor-id",
  ]) {
    await assert.rejects(
      () =>
        requireTeamAuth({
          request: new Request(
            "https://app.docusend.test/api/v2/teams/team_a/items",
            { headers: { [header]: "spoofed_value" } },
          ),
          teamId: "team_a",
          deps: makeDeps(),
        }),
      (err: unknown) =>
        err instanceof AuthGuardError &&
        err.httpStatus === 403 &&
        err.code === "SPOOFED_AUTH_HEADER_REJECTED",
    );
  }
});

test("requireTeamAuth rejects cross-tenant access and insufficient RBAC roles with 403", async () => {
  await assert.rejects(
    () =>
      requireTeamAuth({
        request: new Request(
          "https://app.docusend.test/api/v2/teams/team_b/items",
        ),
        teamId: "team_b",
        deps: makeDeps(),
      }),
    (err: unknown) =>
      err instanceof AuthGuardError &&
      err.httpStatus === 403 &&
      err.code === "TEAM_MEMBERSHIP_REQUIRED",
  );

  await assert.rejects(
    () =>
      requireTeamAuth({
        request: new Request(
          "https://app.docusend.test/api/v2/teams/team_a/items",
        ),
        teamId: "team_a",
        allowedRoles: ["ADMIN"],
        deps: makeDeps({
          findUserTeamMembership: async () => ({
            role: "MEMBER",
            status: "ACTIVE",
            blockedAt: null,
          }),
        }),
      }),
    (err: unknown) =>
      err instanceof AuthGuardError &&
      err.httpStatus === 403 &&
      err.code === "INSUFFICIENT_ROLE",
  );
});

test("requireTeamAuth fails closed on empty allowedRoles, blocked members, and inactive members", async () => {
  await assert.rejects(
    () =>
      requireTeamAuth({
        request: new Request(
          "https://app.docusend.test/api/v2/teams/team_a/items",
        ),
        teamId: "team_a",
        allowedRoles: [],
        deps: makeDeps(),
      }),
    (err: unknown) =>
      err instanceof AuthGuardError &&
      err.httpStatus === 403 &&
      err.code === "EMPTY_ALLOWED_ROLES",
  );

  await assert.rejects(
    () =>
      requireTeamAuth({
        request: new Request(
          "https://app.docusend.test/api/v2/teams/team_a/items",
        ),
        teamId: "team_a",
        deps: makeDeps({
          findUserTeamMembership: async () => ({
            role: "ADMIN",
            status: "ACTIVE",
            blockedAt: new Date("2026-01-01T00:00:00Z"),
          }),
        }),
      }),
    (err: unknown) =>
      err instanceof AuthGuardError &&
      err.httpStatus === 403 &&
      err.code === "MEMBER_BLOCKED",
  );
});

test("requireTeamAuth authenticates valid RestrictedToken and rejects expired or cross-tenant tokens", async () => {
  const rawToken = "ds_live_valid_token_12345";
  const hashed = hashToken(rawToken);

  const okCtx = await requireTeamAuth({
    request: new Request(
      "https://app.docusend.test/api/v2/teams/team_a/items",
      {
        headers: { authorization: `Bearer ${rawToken}` },
      },
    ),
    teamId: "team_a",
    deps: makeDeps({
      getSessionUserId: async () => null,
      findRestrictedToken: async (h) =>
        h === hashed
          ? {
              teamId: "team_a",
              userId: "user_1",
              subjectType: "user",
              mode: "live",
              scopes: "apis.all",
              expires: new Date(Date.now() + 60_000),
            }
          : null,
    }),
  });
  assert.equal(okCtx.authMethod, "restricted_token");

  await assert.rejects(
    () =>
      requireTeamAuth({
        request: new Request(
          "https://app.docusend.test/api/v2/teams/team_b/items",
          { headers: { authorization: `Bearer ${rawToken}` } },
        ),
        teamId: "team_b",
        deps: makeDeps({
          findRestrictedToken: async () => ({
            teamId: "team_a",
            userId: "user_1",
            subjectType: "user",
            mode: "live",
            scopes: "apis.all",
            expires: null,
          }),
        }),
      }),
    (err: unknown) =>
      err instanceof AuthGuardError &&
      err.httpStatus === 403 &&
      err.code === "CROSS_TENANT_TOKEN",
  );

  await assert.rejects(
    () =>
      requireTeamAuth({
        request: new Request(
          "https://app.docusend.test/api/v2/teams/team_a/items",
          { headers: { authorization: `Bearer ${rawToken}` } },
        ),
        teamId: "team_a",
        deps: makeDeps({
          findRestrictedToken: async () => ({
            teamId: "team_a",
            userId: "user_1",
            subjectType: "user",
            mode: "live",
            scopes: "apis.all",
            expires: new Date(Date.now() - 10_000),
          }),
        }),
      }),
    (err: unknown) =>
      err instanceof AuthGuardError &&
      err.httpStatus === 401 &&
      err.code === "EXPIRED_TOKEN",
  );
});

test("shared team guard rejects missing team, unknown token and unrecognized membership role", async () => {
  const request = new Request(
    "https://app.docusend.test/api/v2/teams/team_a/items",
  );
  const expectError = (status: number, code: string) => (error: unknown) =>
    error instanceof AuthGuardError &&
    error.httpStatus === status &&
    error.code === code;

  await assert.rejects(
    () => requireAuthenticatedTeamMember(request, " ", undefined, makeDeps()),
    expectError(400, "MISSING_TEAM_ID"),
  );
  await assert.rejects(
    () =>
      requireAuthenticatedTeamMember(
        new Request(request.url, {
          headers: { authorization: "Bearer fixture-unregistered" },
        }),
        "team_a",
        undefined,
        makeDeps({
          getSessionUserId: async () =>
            assert.fail("Invalid bearer must not fall back to a session"),
        }),
      ),
    expectError(401, "INVALID_TOKEN"),
  );
  await assert.rejects(
    () =>
      requireAuthenticatedTeamMember(
        request,
        "team_a",
        undefined,
        makeDeps({
          findUserTeamMembership: async () => ({
            role: "UNRECOGNIZED",
            status: "ACTIVE",
            blockedAt: null,
          }),
        }),
      ),
    expectError(403, "UNKNOWN_ROLE"),
  );
});

test("session identity uses its ID first and falls back only to a matching email", async () => {
  const expectedEmail = "member@example.invalid";
  const findUser = async (email: string) => {
    assert.equal(email, expectedEmail);
    return { id: "lookup-user" };
  };
  const noLookup = async () => assert.fail("No email lookup expected");
  assert.equal(
    await resolveSessionUserId(
      { id: "session-user", email: expectedEmail },
      noLookup,
    ),
    "session-user",
  );
  assert.equal(
    await resolveSessionUserId({ email: expectedEmail }, findUser),
    "lookup-user",
  );
  assert.equal(
    await resolveSessionUserId({ email: expectedEmail }, async () => null),
    null,
  );
  assert.equal(await resolveSessionUserId(undefined, noLookup), null);
});

test("auth database lookups use the hashed key and combined user-and-team selector", () => {
  assert.deepEqual(sessionEmailLookup("member@example.invalid"), {
    where: { email: "member@example.invalid" },
    select: { id: true },
  });
  assert.deepEqual(restrictedTokenLookup("test-digest"), {
    where: { hashedKey: "test-digest" },
    select: {
      teamId: true,
      userId: true,
      subjectType: true,
      mode: true,
      scopes: true,
      expires: true,
    },
  });
  assert.deepEqual(teamMembershipLookup("user-a", "team-a"), {
    where: { userId_teamId: { userId: "user-a", teamId: "team-a" } },
    select: { role: true, status: true, blockedAt: true },
  });
});

test("team membership is required even when a session is valid", async () => {
  const request = new Request(
    "https://app.docusend.test/api/v2/teams/team_a/items",
  );
  const deps = makeDeps({ findUserTeamMembership: async () => null });
  await assert.rejects(
    () => requireAuthenticatedTeamMember(request, "team_a", undefined, deps),
    (error: unknown) =>
      error instanceof AuthGuardError &&
      error.httpStatus === 403 &&
      error.code === "TEAM_MEMBERSHIP_REQUIRED",
  );
  const authorized = await requireAuthenticatedTeamMember(
    request,
    "team_a",
    undefined,
    makeDeps(),
  );
  assert.equal(authorized.role, "ADMIN");
});
