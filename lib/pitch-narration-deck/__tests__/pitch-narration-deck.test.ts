import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createPitchNarrationDeckHandlers } from "@/app/api/v2/docusend_papermaker/pitch-narration-deck/handlers";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  computeDeckAuditChecksum,
  resolvePitchNarrationSigningSecret,
  verifyDeckAuditChecksum,
} from "@/lib/pitch-narration-deck/crypto";
import {
  PrismaPitchNarrationDeckRepository,
  type CreateDeckRepositoryData,
  type PitchNarrationDeckRepository,
  type UpdateDeckRepositoryPatch,
} from "@/lib/pitch-narration-deck/repository";
import {
  createPitchNarrationDeckService,
  isHlsStreamUrl,
  resolveActiveSlide,
  validateMonotonicChapters,
} from "@/lib/pitch-narration-deck/service";
import {
  PITCH_NARRATION_EVENT_TYPE,
  PITCH_NARRATION_FEATURE_ID,
  PitchNarrationDeckError,
  type NarrationChapter,
  type PitchNarrationDeckCloudEvent,
  type PitchNarrationDeckRecord,
} from "@/lib/pitch-narration-deck/types";

const TEST_SIGNING_SECRET = "test-signing-secret-r35-f61-minimum-16-chars";

const SAMPLE_CHAPTERS: NarrationChapter[] = [
  { slideNumber: 1, title: "Intro", startSeconds: 0, endSeconds: 20 },
  { slideNumber: 2, title: "Market", startSeconds: 20, endSeconds: 55 },
  { slideNumber: 3, title: "Traction", startSeconds: 55 },
];

class InMemoryPitchNarrationDeckRepository implements PitchNarrationDeckRepository {
  private rows = new Map<string, PitchNarrationDeckRecord>();
  private seq = 1;

  async findById(
    teamId: string,
    id: string,
  ): Promise<PitchNarrationDeckRecord | null> {
    const row = this.rows.get(id);
    if (!row || row.teamId !== teamId) return null;
    return row;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<PitchNarrationDeckRecord | null> {
    for (const row of this.rows.values()) {
      if (row.teamId === teamId && row.idempotencyKey === idempotencyKey) {
        return row;
      }
    }
    return null;
  }

  async listByTeam(
    teamId: string,
    documentId?: string,
  ): Promise<PitchNarrationDeckRecord[]> {
    const out: PitchNarrationDeckRecord[] = [];
    for (const row of this.rows.values()) {
      if (row.teamId !== teamId) continue;
      if (documentId && row.documentId !== documentId) continue;
      out.push(row);
    }
    return out;
  }

  async create(
    data: CreateDeckRepositoryData,
  ): Promise<PitchNarrationDeckRecord> {
    const now = new Date();
    const record: PitchNarrationDeckRecord = {
      id: `deck_${this.seq++}`,
      teamId: data.teamId,
      idempotencyKey: data.idempotencyKey,
      documentId: data.documentId,
      mediaStreamUrl: data.mediaStreamUrl,
      chaptersJson: data.chaptersJson,
      watermarkedStream: data.watermarkedStream,
      status: data.status,
      version: data.version,
      auditChecksum: data.auditChecksum,
      payloadJson: data.payloadJson,
      createdByUserId: data.createdByUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.rows.set(record.id, record);
    return record;
  }

  async updateWithOptimisticLock(
    teamId: string,
    id: string,
    expectedVersion: number,
    patch: UpdateDeckRepositoryPatch,
  ): Promise<PitchNarrationDeckRecord | null> {
    const existing = this.rows.get(id);
    if (!existing || existing.teamId !== teamId) return null;
    if (existing.version !== expectedVersion) return null;

    const updated: PitchNarrationDeckRecord = {
      ...existing,
      ...(patch.mediaStreamUrl !== undefined
        ? { mediaStreamUrl: patch.mediaStreamUrl }
        : {}),
      ...(patch.chaptersJson !== undefined
        ? { chaptersJson: patch.chaptersJson }
        : {}),
      ...(patch.watermarkedStream !== undefined
        ? { watermarkedStream: patch.watermarkedStream }
        : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      version: patch.version,
      auditChecksum: patch.auditChecksum,
      ...(patch.payloadJson !== undefined
        ? { payloadJson: patch.payloadJson }
        : {}),
      updatedAt: new Date(),
    };
    this.rows.set(id, updated);
    return updated;
  }

  async delete(teamId: string, id: string): Promise<boolean> {
    const existing = this.rows.get(id);
    if (!existing || existing.teamId !== teamId) return false;
    return this.rows.delete(id);
  }
}

function createMockAuthDeps(overrides?: {
  userId?: string | null;
  role?: string;
  teamId?: string;
  status?: string;
}): AuthDependencies {
  const userId = overrides?.userId === undefined ? "user_1" : overrides.userId;
  const role = overrides?.role ?? "ADMIN";
  const allowedTeamId = overrides?.teamId ?? "team_a";
  const status = overrides?.status ?? "ACTIVE";

  return {
    getSessionUserId: async () => userId,
    findRestrictedToken: async () => null,
    findUserTeamMembership: async (reqUserId, reqTeamId) => {
      if (!reqUserId || reqTeamId !== allowedTeamId) return null;
      return {
        role,
        status,
        blockedAt: null,
      };
    },
  };
}

describe("R35-F61 PitchNarrationDeck chapter sync & HLS helpers", () => {
  it("validates monotonic chapters and rejects non-monotonic or overlapping timestamps", () => {
    const normalized = validateMonotonicChapters(SAMPLE_CHAPTERS);
    assert.equal(normalized.length, 3);
    assert.equal(normalized[0].slideNumber, 1);

    assert.throws(
      () =>
        validateMonotonicChapters([
          { slideNumber: 1, title: "A", startSeconds: 10 },
          { slideNumber: 2, title: "B", startSeconds: 10 },
        ]),
      (err: unknown) =>
        err instanceof PitchNarrationDeckError &&
        err.code === "NON_MONOTONIC_CHAPTERS",
    );

    assert.throws(
      () =>
        validateMonotonicChapters([
          { slideNumber: 1, title: "A", startSeconds: 0, endSeconds: 30 },
          { slideNumber: 2, title: "B", startSeconds: 25 },
        ]),
      (err: unknown) =>
        err instanceof PitchNarrationDeckError &&
        err.code === "OVERLAPPING_CHAPTERS",
    );
  });

  it("resolves active slide accurately across chapter boundaries", () => {
    const start = resolveActiveSlide(SAMPLE_CHAPTERS, 0);
    assert.equal(start.slideNumber, 1);
    assert.equal(start.chapterIndex, 0);

    const middle = resolveActiveSlide(SAMPLE_CHAPTERS, 20);
    assert.equal(middle.slideNumber, 2);
    assert.equal(middle.chapterIndex, 1);

    const finalSlide = resolveActiveSlide(SAMPLE_CHAPTERS, 120);
    assert.equal(finalSlide.slideNumber, 3);
    assert.equal(finalSlide.chapterIndex, 2);

    const beforeFirst = resolveActiveSlide(
      [{ slideNumber: 1, title: "Intro", startSeconds: 5 }],
      2,
    );
    assert.equal(beforeFirst.slideNumber, null);
    assert.equal(beforeFirst.activeChapter, null);
  });

  it("detects HLS stream URLs", () => {
    assert.equal(isHlsStreamUrl("https://cdn.example.com/a/master.m3u8"), true);
    assert.equal(
      isHlsStreamUrl("https://cdn.example.com/a/master.m3u8?token=abc"),
      true,
    );
    assert.equal(isHlsStreamUrl("https://cdn.example.com/a/video.mp4"), false);
  });
});

describe("R35-F61 PitchNarrationDeck crypto", () => {
  it("computes deterministic HMAC-SHA256 checksums and detects tampering", () => {
    const payloadA = {
      teamId: "team_a",
      idempotencyKey: "idem-1",
      documentId: "doc_1",
      mediaStreamUrl: "https://cdn.example.com/pitch.m3u8",
      chapters: SAMPLE_CHAPTERS,
      watermarkedStream: true,
      status: "READY" as const,
      version: 1,
      payload: { b: 2, a: 1 },
    };
    const payloadB = {
      ...payloadA,
      payload: { a: 1, b: 2 },
    };

    const sigA = computeDeckAuditChecksum(payloadA, TEST_SIGNING_SECRET);
    const sigB = computeDeckAuditChecksum(payloadB, TEST_SIGNING_SECRET);
    assert.equal(sigA.length, 64);
    assert.equal(sigA, sigB);
    assert.equal(
      verifyDeckAuditChecksum(payloadA, sigA, TEST_SIGNING_SECRET),
      true,
    );
    assert.equal(
      verifyDeckAuditChecksum(
        { ...payloadA, watermarkedStream: false },
        sigA,
        TEST_SIGNING_SECRET,
      ),
      false,
    );
  });

  it("throws EnvConfigError when no valid signing secret env var is set", () => {
    const saved = {
      PITCH_NARRATION_SIGNING_SECRET:
        process.env.PITCH_NARRATION_SIGNING_SECRET,
      DOCUSEND_SIGNING_SECRET: process.env.DOCUSEND_SIGNING_SECRET,
      SIGNING_SECRET: process.env.SIGNING_SECRET,
    };
    delete process.env.PITCH_NARRATION_SIGNING_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.SIGNING_SECRET;

    try {
      assert.throws(() => resolvePitchNarrationSigningSecret(), EnvConfigError);
    } finally {
      if (saved.PITCH_NARRATION_SIGNING_SECRET !== undefined) {
        process.env.PITCH_NARRATION_SIGNING_SECRET =
          saved.PITCH_NARRATION_SIGNING_SECRET;
      }
      if (saved.DOCUSEND_SIGNING_SECRET !== undefined) {
        process.env.DOCUSEND_SIGNING_SECRET = saved.DOCUSEND_SIGNING_SECRET;
      }
      if (saved.SIGNING_SECRET !== undefined) {
        process.env.SIGNING_SECRET = saved.SIGNING_SECRET;
      }
    }
  });
});

describe("R35-F61 PitchNarrationDeckService resilience & invariants", () => {
  it("handles idempotency replay, optimistic locking 409, tenant isolation, and CloudEvents 1.0", async () => {
    const events: PitchNarrationDeckCloudEvent[] = [];
    const repo = new InMemoryPitchNarrationDeckRepository();
    const service = createPitchNarrationDeckService({
      repository: repo,
      signingSecret: TEST_SIGNING_SECRET,
      eventPublisher: (ev) => {
        events.push(ev);
      },
    });

    const created = await service.create(
      {
        teamId: "team_a",
        idempotencyKey: "idem-key-1",
        documentId: "doc_1",
        mediaStreamUrl: "https://cdn.example.com/pitch/master.m3u8",
        chapters: SAMPLE_CHAPTERS,
        watermarkedStream: true,
      },
      "user_1",
    );
    assert.equal(created.replayed, false);
    assert.equal(created.deck.featureId, PITCH_NARRATION_FEATURE_ID);
    assert.equal(created.deck.isHlsStream, true);
    assert.equal(created.deck.watermarkedStream, true);
    assert.equal(created.event?.specversion, "1.0");
    assert.equal(created.event?.type, PITCH_NARRATION_EVENT_TYPE);
    assert.equal(events.length, 1);

    const replay = await service.create(
      {
        teamId: "team_a",
        idempotencyKey: "idem-key-1",
        documentId: "doc_1",
        mediaStreamUrl: "https://cdn.example.com/pitch/master.m3u8",
        chapters: SAMPLE_CHAPTERS,
      },
      "user_1",
    );
    assert.equal(replay.replayed, true);
    assert.equal(replay.deck.id, created.deck.id);
    assert.equal(replay.event, null);
    assert.equal(events.length, 1);

    await assert.rejects(
      () => service.getById("team_b", created.deck.id),
      (err: unknown) =>
        err instanceof PitchNarrationDeckError && err.httpStatus === 404,
    );

    await assert.rejects(
      () =>
        service.update({
          teamId: "team_a",
          id: created.deck.id,
          expectedVersion: 99,
          status: "ARCHIVED",
        }),
      (err: unknown) =>
        err instanceof PitchNarrationDeckError &&
        err.httpStatus === 409 &&
        err.code === "VERSION_CONFLICT",
    );

    const updated = await service.update({
      teamId: "team_a",
      id: created.deck.id,
      expectedVersion: 1,
      status: "ARCHIVED",
    });
    assert.equal(updated.deck.version, 2);
    assert.equal(updated.deck.status, "ARCHIVED");
    assert.equal(updated.event.type, PITCH_NARRATION_EVENT_TYPE);
  });

  it("enforces token-bucket 429 rate limiting and 5/30s circuit breaker", async () => {
    const repo = new InMemoryPitchNarrationDeckRepository();
    const limiter = new TenantTokenBucketRateLimiter(1, 0.1);
    const serviceRate = createPitchNarrationDeckService({
      repository: repo,
      rateLimiter: limiter,
      signingSecret: TEST_SIGNING_SECRET,
      now: () => 1_000,
    });

    await serviceRate.list("team_a");
    await assert.rejects(
      () => serviceRate.list("team_a"),
      (err: unknown) =>
        err instanceof PitchNarrationDeckError &&
        err.httpStatus === 429 &&
        err.code === "RATE_LIMIT_EXCEEDED" &&
        (err.retryAfterSec ?? 0) >= 1,
    );

    const failingRepo: PitchNarrationDeckRepository = {
      ...repo,
      findById: async () => null,
      findByIdempotencyKey: async () => null,
      listByTeam: async () => {
        throw new Error("db unavailable");
      },
      create: async (d) => repo.create(d),
      updateWithOptimisticLock: async (t, i, v, p) =>
        repo.updateWithOptimisticLock(t, i, v, p),
      delete: async (t, i) => repo.delete(t, i),
    };
    const breaker = new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    const serviceBreaker = createPitchNarrationDeckService({
      repository: failingRepo,
      circuitBreaker: breaker,
      signingSecret: TEST_SIGNING_SECRET,
      now: () => 10_000,
    });

    for (let i = 0; i < 5; i += 1) {
      await assert.rejects(() => serviceBreaker.list("team_a"));
    }

    await assert.rejects(
      () => serviceBreaker.list("team_a"),
      (err: unknown) =>
        err instanceof PitchNarrationDeckError &&
        err.httpStatus === 503 &&
        err.code === "CIRCUIT_OPEN",
    );
  });

  it("exposes PrismaPitchNarrationDeckRepository with full contract", () => {
    const prismaRepo = new PrismaPitchNarrationDeckRepository();
    assert.equal(typeof prismaRepo.findById, "function");
    assert.equal(typeof prismaRepo.findByIdempotencyKey, "function");
    assert.equal(typeof prismaRepo.listByTeam, "function");
    assert.equal(typeof prismaRepo.create, "function");
    assert.equal(typeof prismaRepo.updateWithOptimisticLock, "function");
    assert.equal(typeof prismaRepo.delete, "function");
  });
});

describe("R35-F61 route handlers (Web Response, Cache-Control: no-store)", () => {
  it("handles 201/200/400/401/403/409 and rejects spoofable headers", async () => {
    const repo = new InMemoryPitchNarrationDeckRepository();
    const service = createPitchNarrationDeckService({
      repository: repo,
      signingSecret: TEST_SIGNING_SECRET,
    });
    const handlers = createPitchNarrationDeckHandlers({
      service,
      authDeps: createMockAuthDeps({ userId: "user_1", role: "ADMIN" }),
    });

    const badReq = await handlers.GET(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/pitch-narration-deck",
      ),
    );
    assert.equal(badReq.status, 400);
    assert.equal(badReq.headers.get("cache-control"), "no-store");

    const unauthHandlers = createPitchNarrationDeckHandlers({
      service,
      authDeps: createMockAuthDeps({ userId: null }),
    });
    const unauthRes = await unauthHandlers.GET(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/pitch-narration-deck?teamId=team_a",
      ),
    );
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    const spoofRes = await handlers.GET(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/pitch-narration-deck?teamId=team_a",
        { headers: { "x-tenant-id": "team_other" } },
      ),
    );
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofRes.headers.get("cache-control"), "no-store");

    const createPayload = {
      teamId: "team_a",
      idempotencyKey: "route-idem-1",
      documentId: "doc_pitch_1",
      mediaStreamUrl: "https://cdn.example.com/pitch/master.m3u8",
      chapters: SAMPLE_CHAPTERS,
      watermarkedStream: true,
    };
    const createRes = await handlers.POST(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/pitch-narration-deck",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(createPayload),
        },
      ),
    );
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("cache-control"), "no-store");
    const createdBody = (await createRes.json()) as {
      deck: { id: string; version: number };
      replayed: boolean;
    };
    assert.equal(createdBody.replayed, false);

    const replayRes = await handlers.POST(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/pitch-narration-deck",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(createPayload),
        },
      ),
    );
    assert.equal(replayRes.status, 200);
    assert.equal(replayRes.headers.get("cache-control"), "no-store");

    const getRes = await handlers.GET(
      new Request(
        `http://localhost/api/v2/docusend_papermaker/pitch-narration-deck?teamId=team_a&id=${createdBody.deck.id}&positionSeconds=25`,
      ),
    );
    assert.equal(getRes.status, 200);
    assert.equal(getRes.headers.get("cache-control"), "no-store");
    const getBody = (await getRes.json()) as {
      activeSlide: { slideNumber: number };
    };
    assert.equal(getBody.activeSlide.slideNumber, 2);

    const conflictRes = await handlers.PATCH(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/pitch-narration-deck",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            id: createdBody.deck.id,
            expectedVersion: 99,
            status: "ARCHIVED",
          }),
        },
      ),
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    const memberHandlers = createPitchNarrationDeckHandlers({
      service,
      authDeps: createMockAuthDeps({ userId: "user_2", role: "MEMBER" }),
    });
    const forbiddenDelete = await memberHandlers.DELETE(
      new Request(
        `http://localhost/api/v2/docusend_papermaker/pitch-narration-deck?teamId=team_a&id=${createdBody.deck.id}`,
        { method: "DELETE" },
      ),
    );
    assert.equal(forbiddenDelete.status, 403);
    assert.equal(forbiddenDelete.headers.get("cache-control"), "no-store");

    const deleteRes = await handlers.DELETE(
      new Request(
        `http://localhost/api/v2/docusend_papermaker/pitch-narration-deck?teamId=team_a&id=${createdBody.deck.id}`,
        { method: "DELETE" },
      ),
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");
  });
});
