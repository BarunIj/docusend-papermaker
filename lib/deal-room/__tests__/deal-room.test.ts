import { handleAdvanceDealRoomStage } from "@/app/api/v2/deal-rooms/[slug]/advance/handlers";
import {
  handleCreateDealRoom,
  handleListDealRooms,
} from "@/app/api/v2/teams/[teamId]/deal-rooms/handlers";
import assert from "node:assert/strict";
import test from "node:test";

import { type AuthDependencies } from "@/lib/api/v2/docusend-auth";

import {
  createBuyerSessionToken,
  verifyBuyerSessionToken,
  verifyProviderCallbackSignature,
} from "../crypto";
import { type DealRoomRepository } from "../prisma-repository";
import { DealRoomService, computeDepositCents } from "../service";
import {
  DealRoomError,
  type DealRoomRecord,
  type DealRoomSessionRecord,
  type DealRoomStageEventRecord,
} from "../types";

const TEST_SECRET = "deal-room-test-secret-0123456789";

function createTestRepo(): DealRoomRepository {
  const rooms = new Map<string, DealRoomRecord>();
  const sessions = new Map<string, DealRoomSessionRecord>();
  const events = new Map<string, DealRoomStageEventRecord>();
  let idSeq = 1;

  return {
    async createDealRoom(input) {
      const now = new Date();
      const record: DealRoomRecord = {
        id: `dr_${idSeq++}`,
        ...input,
        active: true,
        version: 1,
        createdAt: now,
        updatedAt: now,
      };
      rooms.set(record.slug, record);
      return record;
    },
    async listDealRoomsByTeam(teamId) {
      return Array.from(rooms.values()).filter((r) => r.teamId === teamId);
    },
    async findDealRoomBySlug(slug) {
      return rooms.get(slug) ?? null;
    },
    async findSession(dealRoomId, buyerEmail) {
      return sessions.get(`${dealRoomId}:${buyerEmail}`) ?? null;
    },
    async upsertSession(session) {
      const key = `${session.dealRoomId}:${session.buyerEmail}`;
      const existing = sessions.get(key);
      if (!existing) {
        const now = new Date();
        const created: DealRoomSessionRecord = {
          ...session,
          id: `drs_${idSeq++}`,
          version: 1,
          createdAt: now,
          updatedAt: now,
        };
        sessions.set(key, created);
        return created;
      }
      const expected = session.expectedVersion ?? session.version;
      if (existing.version !== expected) {
        return null;
      }
      const updated: DealRoomSessionRecord = {
        ...existing,
        ...session,
        id: existing.id,
        version: existing.version + 1,
        updatedAt: new Date(),
      };
      sessions.set(key, updated);
      return updated;
    },
    async findStageEventByKey(idempotencyKey) {
      return events.get(idempotencyKey) ?? null;
    },
    async recordStageEvent(input) {
      const evt: DealRoomStageEventRecord = {
        id: `dre_${idSeq++}`,
        ...input,
        createdAt: new Date(),
      };
      events.set(input.idempotencyKey, evt);
      return evt;
    },
  };
}

function makeAuthDeps(role = "ADMIN"): AuthDependencies {
  return {
    getSessionUserId: async () => "user_1",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async (userId, teamId) =>
      userId === "user_1" && teamId === "team_1"
        ? { role, status: "ACTIVE", blockedAt: null }
        : null,
  };
}

test("DealRoomService completes full 5-stage journey VIEWED -> SELECTED -> SIGNED -> PAID -> BOOKED", async () => {
  const service = new DealRoomService(createTestRepo(), TEST_SECRET);
  const room = await service.createDealRoom("team_1", {
    slug: "acme-retainer-2026",
    title: "Acme 2026 Retainer",
    documensoTemplateId: "tpl_123",
    stripeAccountId: "acct_123",
    calComBookingUrl: "https://cal.com/agency/kickoff",
    packages: [
      {
        id: "pro",
        name: "Pro Growth",
        description: "Full retainer",
        priceCents: 400000,
        depositPercent: 50,
        deliverables: ["Design", "Dev"],
      },
    ],
  });
  assert.equal(computeDepositCents(room.packages[0]), 200000);

  const { session: viewed, buyerToken } = await service.startBuyerView(
    "acme-retainer-2026",
    "buyer@acme.com",
    "Jane Buyer",
  );
  assert.equal(viewed.stage, "VIEWED");

  const sel = await service.advanceStage({
    slug: "acme-retainer-2026",
    buyerToken,
    targetStage: "SELECTED",
    packageId: "pro",
    idempotencyKey: "k-sel-1",
  });
  assert.equal(sel.session.stage, "SELECTED");
  assert.equal(sel.session.quotedAmountCents, 200000);

  // Idempotent replay does not error or double-increment
  const selReplay = await service.advanceStage({
    slug: "acme-retainer-2026",
    buyerToken,
    targetStage: "SELECTED",
    packageId: "pro",
    idempotencyKey: "k-sel-1",
  });
  assert.equal(selReplay.idempotentReplay, true);

  const signed = await service.advanceStage({
    slug: "acme-retainer-2026",
    buyerToken,
    targetStage: "SIGNED",
    signatureEnvelopeId: "documenso_env_99",
    idempotencyKey: "k-sig-1",
  });
  assert.equal(signed.session.stage, "SIGNED");

  const paid = await service.advanceStage({
    slug: "acme-retainer-2026",
    buyerToken,
    targetStage: "PAID",
    paymentIntentId: "pi_stripe_99",
    paidAmountCents: 200000,
    idempotencyKey: "k-pay-1",
  });
  assert.equal(paid.session.stage, "PAID");

  const booked = await service.advanceStage({
    slug: "acme-retainer-2026",
    buyerToken,
    targetStage: "BOOKED",
    bookingId: "cal_booking_99",
    idempotencyKey: "k-book-1",
  });
  assert.equal(booked.session.stage, "BOOKED");
  assert.equal(booked.session.bookingId, "cal_booking_99");
});

test("DealRoomService blocks out-of-order jumps, deposit tampering, stale versions, and forged buyer tokens", async () => {
  const service = new DealRoomService(createTestRepo(), TEST_SECRET);
  await service.createDealRoom("team_1", {
    slug: "guard-test-room",
    title: "Guard Test",
    packages: [
      {
        id: "core",
        name: "Core",
        description: "Core scope",
        priceCents: 100000,
        depositPercent: 50,
        deliverables: ["Item"],
      },
    ],
  });

  const { buyerToken } = await service.startBuyerView(
    "guard-test-room",
    "buyer@test.com",
  );

  // Out-of-order jump VIEWED -> PAID rejected with 409
  await assert.rejects(
    () =>
      service.advanceStage({
        slug: "guard-test-room",
        buyerToken,
        targetStage: "PAID",
        paymentIntentId: "pi_1",
        paidAmountCents: 50000,
        idempotencyKey: "k-jump",
      }),
    (err: unknown) =>
      err instanceof DealRoomError &&
      err.httpStatus === 409 &&
      err.code === "INVALID_STAGE_TRANSITION",
  );

  // Tampered buyer token rejected with 401
  await assert.rejects(
    () =>
      service.advanceStage({
        slug: "guard-test-room",
        buyerToken: `${buyerToken}tampered`,
        targetStage: "SELECTED",
        packageId: "core",
        idempotencyKey: "k-tamper",
      }),
    (err: unknown) => err instanceof DealRoomError && err.httpStatus === 401,
  );

  await service.advanceStage({
    slug: "guard-test-room",
    buyerToken,
    targetStage: "SELECTED",
    packageId: "core",
    idempotencyKey: "k-sel",
  });
  await service.advanceStage({
    slug: "guard-test-room",
    buyerToken,
    targetStage: "SIGNED",
    signatureEnvelopeId: "env_1",
    idempotencyKey: "k-sig",
  });

  // Payment amount tampering rejected with 400
  await assert.rejects(
    () =>
      service.advanceStage({
        slug: "guard-test-room",
        buyerToken,
        targetStage: "PAID",
        paymentIntentId: "pi_tampered",
        paidAmountCents: 100,
        idempotencyKey: "k-pay-bad",
      }),
    (err: unknown) =>
      err instanceof DealRoomError &&
      err.httpStatus === 400 &&
      err.code === "PAYMENT_AMOUNT_MISMATCH",
  );

  // Stale optimistic lock version rejected with 409
  await assert.rejects(
    () =>
      service.advanceStage({
        slug: "guard-test-room",
        buyerToken,
        targetStage: "PAID",
        paymentIntentId: "pi_ok",
        paidAmountCents: 50000,
        idempotencyKey: "k-pay-stale",
        expectedVersion: 1,
      }),
    (err: unknown) =>
      err instanceof DealRoomError &&
      err.httpStatus === 409 &&
      err.code === "VERSION_CONFLICT",
  );
});

test("DealRoom crypto verifies valid HMAC tokens/callbacks and rejects forged ones", () => {
  const tok = createBuyerSessionToken(
    { dealRoomId: "dr_1", buyerEmail: "a@b.com", exp: Date.now() + 60_000 },
    TEST_SECRET,
  );
  const decoded = verifyBuyerSessionToken(tok, TEST_SECRET);
  assert.equal(decoded.dealRoomId, "dr_1");

  const payload = JSON.stringify({ event: "signed" });
  const crypto = require("node:crypto");
  const validSig = crypto
    .createHmac("sha256", TEST_SECRET)
    .update(payload)
    .digest("hex");
  assert.equal(
    verifyProviderCallbackSignature(payload, validSig, TEST_SECRET),
    true,
  );
  assert.equal(
    verifyProviderCallbackSignature(payload, "deadbeef", TEST_SECRET),
    false,
  );
});

test("DealRoom API handlers enforce 401 anonymous, 403 spoofed header, 403 cross-tenant, 403 MEMBER, and 201 ADMIN", async () => {
  const service = new DealRoomService(createTestRepo(), TEST_SECRET);

  const validBody = JSON.stringify({
    slug: "api-room-1",
    title: "API Room",
    packages: [
      {
        id: "p1",
        name: "Basic",
        description: "Desc",
        priceCents: 150000,
        depositPercent: 50,
        deliverables: ["D1"],
      },
    ],
  });

  // 401 anonymous
  const anonRes = await handleCreateDealRoom(
    new Request("https://app.test/api/v2/teams/team_1/deal-rooms", {
      method: "POST",
      body: validBody,
    }),
    "team_1",
    {
      service,
      authDeps: { ...makeAuthDeps(), getSessionUserId: async () => null },
    },
  );
  assert.equal(anonRes.status, 401);

  // 403 spoofed x-tenant-id
  const spoofRes = await handleCreateDealRoom(
    new Request("https://app.test/api/v2/teams/team_1/deal-rooms", {
      method: "POST",
      headers: { "x-tenant-id": "team_other" },
      body: validBody,
    }),
    "team_1",
    { service, authDeps: makeAuthDeps("ADMIN") },
  );
  assert.equal(spoofRes.status, 403);

  // 403 cross-tenant
  const crossRes = await handleListDealRooms(
    new Request("https://app.test/api/v2/teams/team_other/deal-rooms"),
    "team_other",
    { service, authDeps: makeAuthDeps("ADMIN") },
  );
  assert.equal(crossRes.status, 403);

  // 403 MEMBER cannot create
  const memberRes = await handleCreateDealRoom(
    new Request("https://app.test/api/v2/teams/team_1/deal-rooms", {
      method: "POST",
      body: validBody,
    }),
    "team_1",
    { service, authDeps: makeAuthDeps("MEMBER") },
  );
  assert.equal(memberRes.status, 403);

  // 201 ADMIN creates deal room
  const okRes = await handleCreateDealRoom(
    new Request("https://app.test/api/v2/teams/team_1/deal-rooms", {
      method: "POST",
      body: validBody,
    }),
    "team_1",
    { service, authDeps: makeAuthDeps("ADMIN") },
  );
  assert.equal(okRes.status, 201);

  // Public VIEW -> returns buyerToken
  const viewRes = await handleAdvanceDealRoomStage(
    new Request("https://app.test/api/v2/deal-rooms/api-room-1/advance", {
      method: "POST",
      body: JSON.stringify({
        action: "VIEW",
        buyerEmail: "cfo@client.com",
        buyerName: "Client CFO",
      }),
    }),
    "api-room-1",
    { service },
  );
  assert.equal(viewRes.status, 200);
  const viewJson = (await viewRes.json()) as { buyerToken: string };
  assert.ok(viewJson.buyerToken);

  const url = "https://app.test/api/v2/deal-rooms/api-room-1/advance";
  const advance = (body: string, authorization?: string) =>
    handleAdvanceDealRoomStage(
      new Request(url, {
        method: "POST",
        body,
        headers: authorization ? { authorization } : undefined,
      }),
      "api-room-1",
      { service },
    );

  const malformed = await advance("{");
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).code, "INVALID_JSON");

  const selection = {
    targetStage: "SELECTED",
    packageId: "p1",
    expectedVersion: 1,
    idempotencyKey: "api-select-1",
  };
  const unauthenticated = await advance(JSON.stringify(selection));
  assert.equal(unauthenticated.status, 401);
  assert.equal((await unauthenticated.json()).code, "BUYER_TOKEN_REQUIRED");

  const selected = await advance(
    JSON.stringify(selection),
    "Bearer " + viewJson.buyerToken,
  );
  assert.equal(selected.status, 200);
  assert.equal(selected.headers.get("cache-control"), "no-store");
  const selectedBody = await selected.json();
  assert.equal(selectedBody.session.stage, "SELECTED");
  assert.equal(selectedBody.session.quotedAmountCents, 75000);
  assert.equal(selectedBody.idempotentReplay, false);

  const replay = await advance(
    JSON.stringify({ ...selection, buyerToken: viewJson.buyerToken }),
  );
  assert.equal(replay.status, 200);
  const replayBody = await replay.json();
  assert.equal(replayBody.session.version, selectedBody.session.version);
  assert.equal(replayBody.idempotentReplay, true);
});

test("deal room rejects incomplete and inconsistent setup before writing", async () => {
  const service = new DealRoomService(createTestRepo(), TEST_SECRET);
  const pkg = {
    id: "base",
    name: "Base",
    description: "Base package",
    priceCents: 10000,
    depositPercent: 50,
    deliverables: ["Draft"],
  };
  const room = { slug: "sample-room", title: "Sample", packages: [pkg] };
  const cases: Array<
    [Parameters<DealRoomService["createDealRoom"]>[1], string]
  > = [
    [{ ...room, slug: "?" }, "INVALID_SLUG"],
    [{ ...room, title: " " }, "INVALID_TITLE"],
    [{ ...room, packages: [] }, "MISSING_PACKAGES"],
    [{ ...room, packages: [pkg, pkg] }, "DUPLICATE_PACKAGE_ID"],
    [
      { ...room, packages: [{ ...pkg, priceCents: 0 }] },
      "INVALID_PACKAGE_PRICE",
    ],
    [
      { ...room, packages: [{ ...pkg, depositPercent: 101 }] },
      "INVALID_DEPOSIT_PERCENT",
    ],
    [
      { ...room, calComBookingUrl: "http://example.invalid" },
      "INVALID_BOOKING_URL",
    ],
  ];
  for (const [input, code] of cases) {
    await assert.rejects(
      () => service.createDealRoom("team-a", input),
      (error: unknown) =>
        error instanceof DealRoomError &&
        error.httpStatus === 400 &&
        error.code === code,
    );
  }
  assert.deepEqual(await service.listDealRooms("team-a"), []);
  const created = await service.createDealRoom("team-a", room);
  await assert.rejects(
    () => service.createDealRoom("team-a", room),
    (error: unknown) =>
      error instanceof DealRoomError &&
      error.httpStatus === 409 &&
      error.code === "SLUG_CONFLICT",
  );
  assert.deepEqual(await service.listDealRooms("team-a"), [created]);
});
