import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";

import {
  type CloudEventsOutboxHandlerDeps,
  handleDeleteCloudEventsOutbox,
  handleGetCloudEventsOutbox,
  handlePatchCloudEventsOutbox,
  handlePostCloudEventsOutbox,
} from "../../../app/api/v2/docusend_papermaker/cloudevents-outbox/handlers";
import {
  CLOUDEVENTS_OUTBOX_EVENT_TYPE,
  CloudEventsOutboxService,
  InMemoryCloudEventsOutboxRepository,
  type PrismaClientWithCloudEventsOutbox,
  PrismaCloudEventsOutboxRepository,
  type PrismaCloudEventsOutboxRow,
  computeExponentialJitterBackoff,
  verifyOutboxAuditChecksum,
} from "../index";

const TEST_SECRET = "r35-f13-cloudevents-test-signing-secret-2026";
const TEAM_ID = "team_r35_f13";
const USER_ID = "user_admin_1";
const BASE_URL =
  "https://app.docusend.test/api/v2/docusend_papermaker/cloudevents-outbox";

const ENV_KEYS = [
  "DOCUSEND_CLOUDEVENTS_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
] as const;

function makeAuthDeps(
  overrides: Partial<{
    userId: string | null;
    role: string;
    status: string;
    blockedAt: Date | null;
    membershipExists: boolean;
  }> = {},
): AuthDependencies {
  const userId = overrides.userId === undefined ? USER_ID : overrides.userId;
  const role = overrides.role ?? "ADMIN";
  const status = overrides.status ?? "ACTIVE";
  const blockedAt = overrides.blockedAt ?? null;
  const membershipExists = overrides.membershipExists ?? true;

  return {
    async getSessionUserId() {
      return userId;
    },
    async findRestrictedToken() {
      return null;
    },
    async findUserTeamMembership(uid, tid) {
      if (!membershipExists || tid !== TEAM_ID || !uid) return null;
      return { role, status, blockedAt };
    },
  };
}

describe("Feature R35-F13 — CloudEvents & Durable Workflow Bridge", () => {
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    process.env.DOCUSEND_CLOUDEVENTS_SIGNING_SECRET = TEST_SECRET;
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
  });

  it("PrismaCloudEventsOutboxRepository delegates list, create, lookup, optimistic update, and delete to prisma.cloudEventsOutbox", async () => {
    const calls: string[] = [];
    const now = new Date("2026-12-18T12:00:00.000Z");
    const sampleRow: PrismaCloudEventsOutboxRow = {
      id: "ce_prisma_1",
      teamId: TEAM_ID,
      idempotencyKey: "idem-prisma-1",
      eventType: CLOUDEVENTS_OUTBOX_EVENT_TYPE,
      source: "/docusend/prisma-test",
      subject: "envelope/123",
      attemptCount: 0,
      maxAttempts: 3,
      status: "PENDING",
      version: 1,
      auditChecksum: "abc123",
      payloadJson: { step: "init" },
      createdByUserId: USER_ID,
      deliveredAt: null,
      createdAt: now,
      updatedAt: now,
    };

    let currentRow: PrismaCloudEventsOutboxRow | null = sampleRow;

    const fakePrisma: PrismaClientWithCloudEventsOutbox = {
      cloudEventsOutbox: {
        async findMany(args) {
          calls.push(`findMany:${String(args.where.teamId)}`);
          return currentRow ? [currentRow] : [];
        },
        async count(args) {
          calls.push(`count:${String(args.where.teamId)}`);
          return currentRow ? 1 : 0;
        },
        async findFirst(args) {
          calls.push(`findFirst:${String(args.where.id)}`);
          return currentRow && currentRow.id === args.where.id
            ? currentRow
            : null;
        },
        async findUnique(args) {
          calls.push(
            `findUnique:${args.where.teamId_idempotencyKey.idempotencyKey}`,
          );
          return currentRow &&
            currentRow.idempotencyKey ===
              args.where.teamId_idempotencyKey.idempotencyKey
            ? currentRow
            : null;
        },
        async create(args) {
          calls.push(`create:${args.data.idempotencyKey}`);
          currentRow = {
            ...sampleRow,
            ...args.data,
          };
          return currentRow;
        },
        async updateMany(args) {
          calls.push(`updateMany:v${String(args.where.version)}`);
          if (!currentRow || currentRow.version !== args.where.version) {
            return { count: 0 };
          }
          currentRow = {
            ...currentRow,
            status: String(args.data.status),
            attemptCount: Number(args.data.attemptCount),
            version: Number(args.data.version),
            auditChecksum: String(args.data.auditChecksum),
          };
          return { count: 1 };
        },
        async deleteMany(args) {
          calls.push(`deleteMany:${String(args.where.id)}`);
          if (!currentRow || currentRow.id !== args.where.id) {
            return { count: 0 };
          }
          currentRow = null;
          return { count: 1 };
        },
      },
    };

    const repo = new PrismaCloudEventsOutboxRepository(fakePrisma);
    const created = await repo.create({
      teamId: TEAM_ID,
      idempotencyKey: "idem-prisma-1",
      eventType: CLOUDEVENTS_OUTBOX_EVENT_TYPE,
      source: "/docusend/prisma-test",
      subject: "envelope/123",
      attemptCount: 0,
      maxAttempts: 3,
      status: "PENDING",
      version: 1,
      auditChecksum: "abc123",
      payloadJson: { step: "init" },
      createdByUserId: USER_ID,
      deliveredAt: null,
    });
    assert.equal(created.id, "ce_prisma_1");

    const listed = await repo.list({ teamId: TEAM_ID, limit: 10, offset: 0 });
    assert.equal(listed.total, 1);
    assert.equal(listed.items.length, 1);

    const byKey = await repo.findByIdempotencyKey(TEAM_ID, "idem-prisma-1");
    assert.equal(byKey?.id, "ce_prisma_1");

    const conflict = await repo.updateWithOptimisticLock({
      teamId: TEAM_ID,
      id: "ce_prisma_1",
      expectedVersion: 99,
      status: "DELIVERED",
      attemptCount: 1,
      deliveredAt: now,
      payloadJson: { step: "done" },
      auditChecksum: "def456",
    });
    assert.equal(conflict, null);

    const updated = await repo.updateWithOptimisticLock({
      teamId: TEAM_ID,
      id: "ce_prisma_1",
      expectedVersion: 1,
      status: "DELIVERED",
      attemptCount: 1,
      deliveredAt: now,
      payloadJson: { step: "done" },
      auditChecksum: "def456",
    });
    assert.equal(updated?.version, 2);
    assert.equal(updated?.status, "DELIVERED");

    const deleted = await repo.delete(TEAM_ID, "ce_prisma_1", 2);
    assert.equal(deleted, true);
    assert.ok(calls.includes("create:idem-prisma-1"));
    assert.ok(calls.includes(`findMany:${TEAM_ID}`));
    assert.ok(calls.includes("findUnique:idem-prisma-1"));
    assert.ok(calls.includes("updateMany:v99"));
    assert.ok(calls.includes("updateMany:v1"));
    assert.ok(calls.includes("deleteMany:ce_prisma_1"));
  });

  it("supports positive CRUD, CloudEvents 1.0 envelope, HMAC verification, idempotency replay, deliver, retry->dead-letter, and SSE", async () => {
    const repository = new InMemoryCloudEventsOutboxRepository();
    const service = new CloudEventsOutboxService({
      repository,
      nowFn: () => Date.parse("2026-12-18T12:00:00.000Z"),
      randomFn: () => 0.5,
    });
    const deps: CloudEventsOutboxHandlerDeps = {
      service,
      authDeps: makeAuthDeps({ role: "ADMIN" }),
    };

    // 1. Enqueue (POST)
    const enqueueBody = {
      teamId: TEAM_ID,
      idempotencyKey: "idem-flow-01",
      source: "/docusend/envelopes",
      subject: "envelope/env_42",
      maxAttempts: 2,
      payload: { documentId: "doc_42", signerCount: 2 },
    };
    const postRes = await handlePostCloudEventsOutbox(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(enqueueBody),
      }),
      deps,
    );
    assert.equal(postRes.status, 201);
    assert.equal(postRes.headers.get("cache-control"), "no-store");
    const postJson = await postRes.json();
    assert.equal(postJson.replayed, false);
    assert.equal(postJson.record.status, "PENDING");
    assert.equal(postJson.record.version, 1);
    assert.equal(postJson.cloudEvent.specversion, "1.0");
    assert.equal(postJson.cloudEvent.type, CLOUDEVENTS_OUTBOX_EVENT_TYPE);
    assert.equal(postJson.cloudEvent.datacontenttype, "application/json");
    assert.equal(
      verifyOutboxAuditChecksum(
        {
          teamId: postJson.record.teamId,
          idempotencyKey: postJson.record.idempotencyKey,
          eventType: postJson.record.eventType,
          source: postJson.record.source,
          subject: postJson.record.subject,
          payloadJson: postJson.record.payloadJson,
        },
        postJson.record.auditChecksum,
      ),
      true,
    );

    // 2. Idempotency replay (POST same key & payload)
    const replayRes = await handlePostCloudEventsOutbox(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(enqueueBody),
      }),
      deps,
    );
    assert.equal(replayRes.status, 200);
    const replayJson = await replayRes.json();
    assert.equal(replayJson.replayed, true);
    assert.equal(replayJson.record.id, postJson.record.id);

    // 3. Idempotency conflict (same key, different payload -> 409)
    const conflictRes = await handlePostCloudEventsOutbox(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...enqueueBody,
          payload: { documentId: "doc_42", signerCount: 99 },
        }),
      }),
      deps,
    );
    assert.equal(conflictRes.status, 409);

    // 4. List (GET)
    const listRes = await handleGetCloudEventsOutbox(
      new Request(`${BASE_URL}?teamId=${TEAM_ID}`),
      deps,
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("cache-control"), "no-store");
    const listJson = await listRes.json();
    assert.equal(listJson.total, 1);
    assert.equal(listJson.items[0].id, postJson.record.id);

    // 5. Retry #1 -> RETRY_SCHEDULED with exponential jitter backoff
    const retry1Res = await handlePatchCloudEventsOutbox(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: TEAM_ID,
          id: postJson.record.id,
          expectedVersion: 1,
          action: "retry",
          failureReason: "Downstream timeout",
          baseBackoffMs: 1000,
        }),
      }),
      deps,
    );
    assert.equal(retry1Res.status, 200);
    const retry1Json = await retry1Res.json();
    assert.equal(retry1Json.record.status, "RETRY_SCHEDULED");
    assert.equal(retry1Json.record.attemptCount, 1);
    assert.equal(retry1Json.record.version, 2);
    assert.equal(retry1Json.backoff.delayMs, 750);

    // 6. Retry #2 (reaches maxAttempts=2) -> auto DEAD_LETTER
    const retry2Res = await handlePatchCloudEventsOutbox(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: TEAM_ID,
          id: postJson.record.id,
          expectedVersion: 2,
          action: "retry",
          failureReason: "Downstream still failing",
        }),
      }),
      deps,
    );
    assert.equal(retry2Res.status, 200);
    const retry2Json = await retry2Res.json();
    assert.equal(retry2Json.record.status, "DEAD_LETTER");
    assert.equal(retry2Json.record.attemptCount, 2);
    assert.equal(retry2Json.record.version, 3);

    // 7. Requeue from DEAD_LETTER -> PENDING, then deliver via SSE (?stream=true)
    const requeueRes = await handlePatchCloudEventsOutbox(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: TEAM_ID,
          id: postJson.record.id,
          expectedVersion: 3,
          action: "requeue",
        }),
      }),
      deps,
    );
    assert.equal(requeueRes.status, 200);
    const requeueJson = await requeueRes.json();
    assert.equal(requeueJson.record.status, "PENDING");
    assert.equal(requeueJson.record.version, 4);

    const sseDeliverRes = await handlePatchCloudEventsOutbox(
      new Request(`${BASE_URL}?stream=true`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
        },
        body: JSON.stringify({
          teamId: TEAM_ID,
          id: postJson.record.id,
          expectedVersion: 4,
          action: "deliver",
        }),
      }),
      deps,
    );
    assert.equal(sseDeliverRes.status, 200);
    assert.ok(
      sseDeliverRes.headers.get("content-type")?.includes("text/event-stream"),
    );
    assert.equal(sseDeliverRes.headers.get("cache-control"), "no-store");
    const sseText = await sseDeliverRes.text();
    assert.ok(sseText.includes("event: progress"));
    assert.ok(sseText.includes("event: cloudevent"));
    assert.ok(sseText.includes("event: complete"));
    assert.ok(sseText.includes(CLOUDEVENTS_OUTBOX_EVENT_TYPE));

    // 8. Delete record (ADMIN)
    const delRes = await handleDeleteCloudEventsOutbox(
      new Request(
        `${BASE_URL}?teamId=${TEAM_ID}&id=${postJson.record.id}&expectedVersion=5`,
        { method: "DELETE" },
      ),
      deps,
    );
    assert.equal(delRes.status, 200);
    const delJson = await delRes.json();
    assert.equal(delJson.deleted, true);

    // Sanity check backoff helper directly
    const backoff = computeExponentialJitterBackoff({
      attempt: 3,
      baseMs: 500,
      maxMs: 10_000,
      nowMs: 1_000,
      randomFn: () => 1,
    });
    assert.equal(backoff.delayMs, 2000);
  });

  it("enforces negative paths: Zod 400, 401 unauthenticated, 403 spoofed headers & RBAC, 404, 409 lock, 429 rate limit, 503 circuit breaker, and missing env secret", async () => {
    const repository = new InMemoryCloudEventsOutboxRepository();
    const circuitBreaker = new TenantSlidingWindowCircuitBreaker(
      2,
      30_000,
      15_000,
    );
    const rateLimiter = new TenantTokenBucketRateLimiter(10, 0.01);
    const service = new CloudEventsOutboxService({
      repository,
      circuitBreaker,
      rateLimiter,
    });
    const adminDeps: CloudEventsOutboxHandlerDeps = {
      service,
      authDeps: makeAuthDeps({ role: "ADMIN" }),
    };

    // Zod 400
    const badQueryRes = await handleGetCloudEventsOutbox(
      new Request(`${BASE_URL}?teamId=`),
      adminDeps,
    );
    assert.equal(badQueryRes.status, 400);
    assert.equal(badQueryRes.headers.get("cache-control"), "no-store");

    const badJsonRes = await handlePostCloudEventsOutbox(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not-json",
      }),
      adminDeps,
    );
    assert.equal(badJsonRes.status, 400);

    // 401 unauthenticated
    const unauthRes = await handleGetCloudEventsOutbox(
      new Request(`${BASE_URL}?teamId=${TEAM_ID}`),
      {
        service,
        authDeps: makeAuthDeps({ userId: null }),
      },
    );
    assert.equal(unauthRes.status, 401);

    // 403 spoofed header
    const spoofedRes = await handleGetCloudEventsOutbox(
      new Request(`${BASE_URL}?teamId=${TEAM_ID}`, {
        headers: { "x-tenant-id": "evil_tenant" },
      }),
      adminDeps,
    );
    assert.equal(spoofedRes.status, 403);
    const spoofedJson = await spoofedRes.json();
    assert.equal(spoofedJson.error, "SPOOFED_AUTH_HEADER_REJECTED");

    // 403 RBAC: MEMBER cannot DELETE
    const memberDeleteRes = await handleDeleteCloudEventsOutbox(
      new Request(`${BASE_URL}?teamId=${TEAM_ID}&id=ce_any`, {
        method: "DELETE",
      }),
      {
        service,
        authDeps: makeAuthDeps({ role: "MEMBER" }),
      },
    );
    assert.equal(memberDeleteRes.status, 403);
    const memberDeleteJson = await memberDeleteRes.json();
    assert.equal(memberDeleteJson.error, "INSUFFICIENT_ROLE");

    // 404 not found
    const notFoundRes = await handlePatchCloudEventsOutbox(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: TEAM_ID,
          id: "ce_missing",
          expectedVersion: 1,
          action: "deliver",
        }),
      }),
      adminDeps,
    );
    assert.equal(notFoundRes.status, 404);

    // Enqueue one record to test 409 optimistic lock
    const createdRes = await handlePostCloudEventsOutbox(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: TEAM_ID,
          idempotencyKey: "idem-lock-test",
          source: "/docusend/lock",
          subject: "envelope/lock",
          payload: { ok: true },
        }),
      }),
      adminDeps,
    );
    assert.equal(createdRes.status, 201);
    const createdJson = await createdRes.json();

    const staleLockRes = await handlePatchCloudEventsOutbox(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: TEAM_ID,
          id: createdJson.record.id,
          expectedVersion: 99,
          action: "deliver",
        }),
      }),
      adminDeps,
    );
    assert.equal(staleLockRes.status, 409);

    // 503 circuit breaker open
    circuitBreaker.recordFailure(TEAM_ID);
    circuitBreaker.recordFailure(TEAM_ID);
    const cbOpenRes = await handleGetCloudEventsOutbox(
      new Request(`${BASE_URL}?teamId=${TEAM_ID}`),
      adminDeps,
    );
    assert.equal(cbOpenRes.status, 503);
    circuitBreaker.reset(TEAM_ID);

    // 429 rate limit exceeded
    const tightLimiter = new TenantTokenBucketRateLimiter(1, 0.01);
    const tightService = new CloudEventsOutboxService({
      repository,
      rateLimiter: tightLimiter,
    });
    const tightDeps: CloudEventsOutboxHandlerDeps = {
      service: tightService,
      authDeps: makeAuthDeps({ role: "ADMIN" }),
    };
    const firstAllowed = await handleGetCloudEventsOutbox(
      new Request(`${BASE_URL}?teamId=${TEAM_ID}`),
      tightDeps,
    );
    assert.equal(firstAllowed.status, 200);
    const rateLimited = await handleGetCloudEventsOutbox(
      new Request(`${BASE_URL}?teamId=${TEAM_ID}`),
      tightDeps,
    );
    assert.equal(rateLimited.status, 429);
    assert.ok(rateLimited.headers.get("retry-after"));

    // Missing signing secret env var -> 500 ENV_CONFIG_ERROR (no hardcoded fallback)
    for (const key of ENV_KEYS) {
      delete process.env[key];
    }
    const missingSecretRes = await handlePostCloudEventsOutbox(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: TEAM_ID,
          idempotencyKey: "idem-no-secret",
          source: "/docusend/no-secret",
          subject: "envelope/no-secret",
          payload: { ok: true },
        }),
      }),
      adminDeps,
    );
    assert.equal(missingSecretRes.status, 500);
    const missingSecretJson = await missingSecretRes.json();
    assert.equal(missingSecretJson.error, "ENV_CONFIG_ERROR");
  });
});
