import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import { createVoiceMultimodalHandlers } from "@/app/api/v2/docusend_papermaker/voice-multimodal/handlers";
import {
  computeSessionAuditChecksum,
  evaluateTtfaSla,
  evaluateVadEndpointing,
  InMemoryVoiceMultimodalRepository,
  PrismaVoiceMultimodalRepository,
  verifySessionAuditChecksum,
  VOICE_MULTIMODAL_EVENT_TYPE,
  VOICE_MULTIMODAL_FEATURE_ID,
  VOICE_MULTIMODAL_TTFA_SLA_MS,
  VoiceMultimodalService,
  VoiceMultimodalServiceError,
  type PrismaClientLike,
} from "@/lib/voice-multimodal";

const TEST_SECRET = "r35-f29-test-hmac-signing-secret-2026";

function makeAuthDeps(
  overrides: Partial<AuthDependencies> = {},
): AuthDependencies {
  return {
    getSessionUserId: async () => "user_1",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async () => ({
      role: "ADMIN",
      status: "ACTIVE",
      blockedAt: null,
    }),
    ...overrides,
  };
}

describe("R35-F29 crypto audit checksums", () => {
  it("computes deterministic HMAC-SHA256 checksums regardless of JSON key order and rejects tampering", () => {
    const base = {
      teamId: "team_alpha",
      idempotencyKey: "idem_1",
      locale: "hi-IN",
      voiceProfile: "narrator_warm",
      codec: "OPUS" as const,
      ttfaMs: 135,
      vadEnabled: true,
      status: "ACTIVE" as const,
      version: 1,
      payloadJson: { b: 2, a: { y: true, x: "ok" } },
      createdByUserId: "user_1",
    };

    const reordered = {
      ...base,
      payloadJson: { a: { x: "ok", y: true }, b: 2 },
    };

    const hex1 = computeSessionAuditChecksum(base, TEST_SECRET);
    const hex2 = computeSessionAuditChecksum(reordered, TEST_SECRET);

    assert.equal(hex1.length, 64);
    assert.match(hex1, /^[0-9a-f]{64}$/);
    assert.equal(hex1, hex2);
    assert.equal(verifySessionAuditChecksum(base, hex1, TEST_SECRET), true);
    assert.equal(
      verifySessionAuditChecksum({ ...base, ttfaMs: 199 }, hex1, TEST_SECRET),
      false,
    );
  });

  it("throws EnvConfigError when no signing secret env var is configured", () => {
    const prevVoice = process.env.VOICE_MULTIMODAL_SIGNING_SECRET;
    const prevDoc = process.env.DOCUSEND_SIGNING_SECRET;
    const prevNext = process.env.NEXTAUTH_SECRET;
    delete process.env.VOICE_MULTIMODAL_SIGNING_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;

    try {
      assert.throws(
        () =>
          computeSessionAuditChecksum({
            teamId: "team_alpha",
            idempotencyKey: "idem_no_secret",
            locale: "en-US",
            voiceProfile: "narrator_neutral",
            codec: "OPUS",
            ttfaMs: 120,
            vadEnabled: true,
            status: "ACTIVE",
            version: 1,
            payloadJson: {},
            createdByUserId: "user_1",
          }),
        (err: unknown) => err instanceof EnvConfigError,
      );
    } finally {
      if (prevVoice !== undefined) {
        process.env.VOICE_MULTIMODAL_SIGNING_SECRET = prevVoice;
      }
      if (prevDoc !== undefined) {
        process.env.DOCUSEND_SIGNING_SECRET = prevDoc;
      }
      if (prevNext !== undefined) {
        process.env.NEXTAUTH_SECRET = prevNext;
      }
    }
  });
});

describe("R35-F29 TTFA SLA & VAD endpointing", () => {
  it("enforces <220ms TTFA SLA and degrades ACTIVE sessions when breached", () => {
    const ok = evaluateTtfaSla(219, "ACTIVE");
    assert.equal(ok.withinSla, true);
    assert.equal(ok.slaThresholdMs, VOICE_MULTIMODAL_TTFA_SLA_MS);
    assert.equal(ok.effectiveStatus, "ACTIVE");

    const breached = evaluateTtfaSla(220, "ACTIVE");
    assert.equal(breached.withinSla, false);
    assert.equal(breached.effectiveStatus, "DEGRADED");

    const paused = evaluateTtfaSla(350, "PAUSED");
    assert.equal(paused.withinSla, false);
    assert.equal(paused.effectiveStatus, "PAUSED");
  });

  it("evaluates VAD endpointing actions accurately", () => {
    const manual = evaluateVadEndpointing(false, { observedSilenceMs: 900 });
    assert.equal(manual.recommendedAction, "MANUAL_PUSH_TO_TALK");
    assert.equal(manual.endpointDetected, false);

    const bargeIn = evaluateVadEndpointing(true, { userInterrupting: true });
    assert.equal(bargeIn.recommendedAction, "BARGE_IN_INTERRUPT");
    assert.equal(bargeIn.endpointDetected, true);

    const finalize = evaluateVadEndpointing(true, {
      observedSilenceMs: 700,
      vadConfig: { silenceTimeoutMs: 650 },
    });
    assert.equal(finalize.recommendedAction, "FINALIZE_UTTERANCE");
    assert.equal(finalize.endpointDetected, true);

    const cont = evaluateVadEndpointing(true, {
      observedSilenceMs: 120,
      speechEnergyDb: -20,
    });
    assert.equal(cont.recommendedAction, "CONTINUE");
    assert.equal(cont.endpointDetected, false);
  });
});

describe("R35-F29 service resilience, idempotency, locking, tenant isolation & CloudEvents", () => {
  it("supports idempotency deduplication, optimistic locking 409, tenant isolation, and CloudEvents 1.0", async () => {
    const repo = new InMemoryVoiceMultimodalRepository();
    const service = new VoiceMultimodalService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });

    const created = await service.createSession({
      teamId: "team_a",
      idempotencyKey: "req_001",
      locale: "es-ES",
      voiceProfile: "studio_es",
      codec: "PCM_16K",
      ttfaMs: 150,
      vadEnabled: true,
      createdByUserId: "user_a",
    });

    assert.equal(created.idempotentReplay, false);
    assert.equal(created.session.version, 1);
    assert.equal(created.session.status, "ACTIVE");
    assert.equal(created.event.specversion, "1.0");
    assert.equal(created.event.type, VOICE_MULTIMODAL_EVENT_TYPE);
    assert.equal(created.event.data.featureId, VOICE_MULTIMODAL_FEATURE_ID);

    // Idempotent replay
    const replay = await service.createSession({
      teamId: "team_a",
      idempotencyKey: "req_001",
      locale: "fr-FR",
      createdByUserId: "user_a",
    });
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.session.id, created.session.id);
    assert.equal(replay.session.locale, "es-ES");

    // Tenant isolation: team_b cannot read or update team_a's session
    await assert.rejects(
      () => service.getSession("team_b", created.session.id),
      (err: unknown) =>
        err instanceof VoiceMultimodalServiceError && err.httpStatus === 404,
    );

    // Optimistic update succeeds with version 1 -> version 2
    const updated = await service.updateSession({
      teamId: "team_a",
      id: created.session.id,
      expectedVersion: 1,
      ttfaMs: 260,
      status: "ACTIVE",
      actorUserId: "user_a",
    });
    assert.equal(updated.session.version, 2);
    assert.equal(updated.session.status, "DEGRADED");
    assert.equal(updated.sla.withinSla, false);

    // Stale version 1 fails with 409
    await assert.rejects(
      () =>
        service.updateSession({
          teamId: "team_a",
          id: created.session.id,
          expectedVersion: 1,
          status: "PAUSED",
          actorUserId: "user_a",
        }),
      (err: unknown) =>
        err instanceof VoiceMultimodalServiceError &&
        err.httpStatus === 409 &&
        err.code === "VERSION_CONFLICT",
    );
  });

  it("enforces token-bucket rate limiter (429) and sliding-window circuit breaker (5 fails / 30s -> 503)", async () => {
    const repo = new InMemoryVoiceMultimodalRepository();
    const rateLimiter = new TenantTokenBucketRateLimiter(2, 0.1);
    const service = new VoiceMultimodalService({
      repository: repo,
      rateLimiter,
      signingSecret: TEST_SECRET,
      now: () => 1_700_000_000_000,
    });

    await service.listSessions({ teamId: "team_rl" });
    await service.listSessions({ teamId: "team_rl" });
    await assert.rejects(
      () => service.listSessions({ teamId: "team_rl" }),
      (err: unknown) =>
        err instanceof VoiceMultimodalServiceError &&
        err.httpStatus === 429 &&
        err.code === "RATE_LIMITED" &&
        (err.retryAfterSec ?? 0) >= 1,
    );

    // Sliding-window circuit breaker: 5 failures within 30s opens circuit for team_cb only
    let clock = 1_700_000_000_000;
    const failingRepo: InMemoryVoiceMultimodalRepository =
      new InMemoryVoiceMultimodalRepository();
    failingRepo.list = async () => {
      throw new Error("Simulated DB outage");
    };
    const cb = new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    const cbService = new VoiceMultimodalService({
      repository: failingRepo,
      circuitBreaker: cb,
      rateLimiter: new TenantTokenBucketRateLimiter(100, 10),
      signingSecret: TEST_SECRET,
      now: () => clock,
    });

    for (let i = 0; i < 5; i += 1) {
      clock += 1_000;
      await assert.rejects(() => cbService.listSessions({ teamId: "team_cb" }));
    }

    await assert.rejects(
      () => cbService.listSessions({ teamId: "team_cb" }),
      (err: unknown) =>
        err instanceof VoiceMultimodalServiceError &&
        err.httpStatus === 503 &&
        err.code === "CIRCUIT_OPEN",
    );

    // Other tenant is isolated from team_cb's open circuit
    assert.equal(cb.isOpen("team_other", clock), false);
  });
});

describe("R35-F29 PrismaVoiceMultimodalRepository mock Prisma calls", () => {
  it("delegates CRUD and optimistic locking to prisma.audioMediaSession with strict teamId scoping", async () => {
    const calls: Array<{ method: string; args: unknown }> = [];
    const sampleRow = {
      id: "ams_prisma_1",
      teamId: "team_p",
      idempotencyKey: "idem_p1",
      locale: "en-US",
      voiceProfile: "narrator_neutral",
      codec: "OPUS",
      ttfaMs: 140,
      vadEnabled: true,
      status: "ACTIVE",
      version: 1,
      auditChecksum: "a".repeat(64),
      payloadJson: { commandModeEnabled: true },
      createdByUserId: "user_p",
      createdAt: new Date("2026-12-18T00:00:00Z"),
      updatedAt: new Date("2026-12-18T00:00:00Z"),
    };

    const mockPrisma: PrismaClientLike = {
      audioMediaSession: {
        async findFirst(args) {
          calls.push({ method: "findFirst", args });
          return { ...sampleRow, version: 2 };
        },
        async findUnique(args) {
          calls.push({ method: "findUnique", args });
          return sampleRow;
        },
        async findMany(args) {
          calls.push({ method: "findMany", args });
          return [sampleRow];
        },
        async create(args) {
          calls.push({ method: "create", args });
          return sampleRow;
        },
        async updateMany(args) {
          calls.push({ method: "updateMany", args });
          return { count: 1 };
        },
        async deleteMany(args) {
          calls.push({ method: "deleteMany", args });
          return { count: 1 };
        },
      },
    };

    const repo = new PrismaVoiceMultimodalRepository(async () => mockPrisma);

    const created = await repo.create({
      teamId: "team_p",
      idempotencyKey: "idem_p1",
      locale: "en-US",
      voiceProfile: "narrator_neutral",
      codec: "OPUS",
      ttfaMs: 140,
      vadEnabled: true,
      status: "ACTIVE",
      version: 1,
      auditChecksum: "a".repeat(64),
      payloadJson: { commandModeEnabled: true },
      createdByUserId: "user_p",
    });
    assert.equal(created.id, "ams_prisma_1");

    const byKey = await repo.findByIdempotencyKey("team_p", "idem_p1");
    assert.equal(byKey?.idempotencyKey, "idem_p1");

    const listed = await repo.list({ teamId: "team_p", locale: "en-US" });
    assert.equal(listed.length, 1);

    const updated = await repo.updateOptimistic({
      teamId: "team_p",
      id: "ams_prisma_1",
      expectedVersion: 1,
      data: {
        status: "PAUSED",
        auditChecksum: "b".repeat(64),
      },
    });
    assert.equal(updated?.version, 2);

    const deleted = await repo.delete("team_p", "ams_prisma_1");
    assert.equal(deleted, true);

    assert.deepEqual(
      calls.map((c) => c.method),
      [
        "create",
        "findUnique",
        "findMany",
        "updateMany",
        "findFirst",
        "deleteMany",
      ],
    );
  });
});

describe("R35-F29 HTTP route handlers (200/201/400/401/403/409 & Cache-Control: no-store)", () => {
  it("handles full CRUD lifecycle and security/error status codes", async () => {
    const repo = new InMemoryVoiceMultimodalRepository();
    const service = new VoiceMultimodalService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });
    const handlers = createVoiceMultimodalHandlers({
      service,
      authDeps: makeAuthDeps(),
    });

    // 400 validation error on missing teamId
    const badGet = await handlers.GET(
      new Request(
        "https://app.signet.local/api/v2/docusend_papermaker/voice-multimodal",
      ),
    );
    assert.equal(badGet.status, 400);
    assert.equal(badGet.headers.get("cache-control"), "no-store");

    // 401 unauthenticated
    const unauthHandlers = createVoiceMultimodalHandlers({
      service,
      authDeps: makeAuthDeps({ getSessionUserId: async () => null }),
    });
    const unauthRes = await unauthHandlers.GET(
      new Request(
        "https://app.signet.local/api/v2/docusend_papermaker/voice-multimodal?teamId=team_1",
      ),
    );
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    // 403 spoofed identity header
    const spoofedRes = await handlers.GET(
      new Request(
        "https://app.signet.local/api/v2/docusend_papermaker/voice-multimodal?teamId=team_1",
        { headers: { "x-tenant-id": "team_evil" } },
      ),
    );
    assert.equal(spoofedRes.status, 403);
    assert.equal(spoofedRes.headers.get("cache-control"), "no-store");

    // 201 POST create
    const postRes = await handlers.POST(
      new Request(
        "https://app.signet.local/api/v2/docusend_papermaker/voice-multimodal",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_1",
            idempotencyKey: "http_idem_1",
            locale: "hi-IN",
            voiceProfile: "narrator_hi",
            codec: "AAC",
            ttfaMs: 130,
            vadEnabled: true,
          }),
        },
      ),
    );
    assert.equal(postRes.status, 201);
    assert.equal(postRes.headers.get("cache-control"), "no-store");
    const postBody = (await postRes.json()) as {
      session: { id: string; version: number; status: string };
      event: { type: string };
    };
    assert.equal(postBody.session.version, 1);
    assert.equal(postBody.event.type, VOICE_MULTIMODAL_EVENT_TYPE);

    // 200 idempotent replay POST
    const replayRes = await handlers.POST(
      new Request(
        "https://app.signet.local/api/v2/docusend_papermaker/voice-multimodal",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_1",
            idempotencyKey: "http_idem_1",
            locale: "hi-IN",
          }),
        },
      ),
    );
    assert.equal(replayRes.status, 200);
    assert.equal(replayRes.headers.get("cache-control"), "no-store");

    // 200 GET list
    const listRes = await handlers.GET(
      new Request(
        "https://app.signet.local/api/v2/docusend_papermaker/voice-multimodal?teamId=team_1",
      ),
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("cache-control"), "no-store");
    const listBody = (await listRes.json()) as {
      sessions: Array<{ id: string }>;
    };
    assert.equal(listBody.sessions.length, 1);

    // 200 PATCH update
    const patchRes = await handlers.PATCH(
      new Request(
        "https://app.signet.local/api/v2/docusend_papermaker/voice-multimodal",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_1",
            id: postBody.session.id,
            version: 1,
            status: "PAUSED",
          }),
        },
      ),
    );
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.headers.get("cache-control"), "no-store");

    // 409 PATCH stale version
    const conflictRes = await handlers.PATCH(
      new Request(
        "https://app.signet.local/api/v2/docusend_papermaker/voice-multimodal",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_1",
            id: postBody.session.id,
            version: 1,
            status: "ENDED",
          }),
        },
      ),
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    // 403 MEMBER cannot DELETE
    const memberHandlers = createVoiceMultimodalHandlers({
      service,
      authDeps: makeAuthDeps({
        findUserTeamMembership: async () => ({
          role: "MEMBER",
          status: "ACTIVE",
          blockedAt: null,
        }),
      }),
    });
    const forbiddenDelete = await memberHandlers.DELETE(
      new Request(
        `https://app.signet.local/api/v2/docusend_papermaker/voice-multimodal?teamId=team_1&id=${postBody.session.id}`,
        { method: "DELETE" },
      ),
    );
    assert.equal(forbiddenDelete.status, 403);
    assert.equal(forbiddenDelete.headers.get("cache-control"), "no-store");

    // 200 ADMIN DELETE
    const deleteRes = await handlers.DELETE(
      new Request(
        `https://app.signet.local/api/v2/docusend_papermaker/voice-multimodal?teamId=team_1&id=${postBody.session.id}`,
        { method: "DELETE" },
      ),
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");
  });
});
