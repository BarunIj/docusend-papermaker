import assert from "node:assert/strict";
import { describe, it, beforeEach, afterEach } from "node:test";
import { hashToken } from "@/lib/api/auth/token";
import {
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  computeBundleChecksumHex,
  InMemoryPitchPublishRepository,
  PitchPublishPipelineService,
  PrismaPitchPublishRepository,
  signRevisionEnvelope,
  verifyRevisionSignature,
} from "@/lib/pitch-publish-pipeline";
import type { PitchPublishRevisionEntry } from "@/lib/pitch-publish-pipeline/types";
import {
  handleDeletePitchPublish,
  handleGetPitchPublish,
  handlePatchPitchPublish,
  handlePostPitchPublish,
  type PitchPublishHandlerDeps,
} from "@/app/api/v2/docusend_papermaker/pitch-publish-pipeline/handlers";

const TEST_SECRET = "test-pitch-publish-signing-secret-0123456789";

function createTestAuthDeps(overrides?: {
  sessionUserId?: string | null;
  role?: string;
  teamId?: string;
  blockedAt?: Date | null;
  status?: string;
  validToken?: string;
  tokenTeamId?: string;
}) {
  return {
    getSessionUserId: async () =>
      overrides?.sessionUserId === undefined
        ? "user_admin_1"
        : overrides.sessionUserId,
    findRestrictedToken: async (hashed: string) => {
      if (!overrides?.validToken) return null;
      const expected = hashToken(overrides.validToken);
      if (hashed !== expected) return null;
      return {
        teamId: overrides.tokenTeamId ?? overrides.teamId ?? "team_a",
        userId: "user_tok_1",
        subjectType: "USER",
        mode: "READ_WRITE",
        expires: new Date(Date.now() + 60_000),
      };
    },
    findUserTeamMembership: async (_userId: string, teamId: string) => {
      if (overrides?.teamId && teamId !== overrides.teamId) {
        return null;
      }
      return {
        role: overrides?.role ?? "ADMIN",
        status: overrides?.status ?? "ACTIVE",
        blockedAt: overrides?.blockedAt ?? null,
      };
    },
  };
}

describe("R35-F74 Automated Pitch-to-Room Publish Pipeline", () => {
  let savedPitchSecret: string | undefined;
  let savedDocuSendSecret: string | undefined;
  let savedNextAuthSecret: string | undefined;
  let repo: InMemoryPitchPublishRepository;
  let service: PitchPublishPipelineService;
  let deps: PitchPublishHandlerDeps;

  beforeEach(() => {
    savedPitchSecret = process.env.PITCH_PUBLISH_SECRET;
    savedDocuSendSecret = process.env.DOCUSEND_SIGNING_SECRET;
    savedNextAuthSecret = process.env.NEXTAUTH_SECRET;
    process.env.PITCH_PUBLISH_SECRET = TEST_SECRET;
    process.env.NEXTAUTH_SECRET = TEST_SECRET;

    repo = new InMemoryPitchPublishRepository();
    service = new PitchPublishPipelineService({ repository: repo });
    deps = {
      service,
      authDeps: createTestAuthDeps({ teamId: "team_a", role: "ADMIN" }),
    };
  });

  afterEach(() => {
    if (savedPitchSecret === undefined) delete process.env.PITCH_PUBLISH_SECRET;
    else process.env.PITCH_PUBLISH_SECRET = savedPitchSecret;
    if (savedDocuSendSecret === undefined)
      delete process.env.DOCUSEND_SIGNING_SECRET;
    else process.env.DOCUSEND_SIGNING_SECRET = savedDocuSendSecret;
    if (savedNextAuthSecret === undefined) delete process.env.NEXTAUTH_SECRET;
    else process.env.NEXTAUTH_SECRET = savedNextAuthSecret;
  });

  it("exports PrismaPitchPublishRepository implementing the repository contract", () => {
    const prismaRepo = new PrismaPitchPublishRepository();
    assert.equal(typeof prismaRepo.listByTeam, "function");
    assert.equal(typeof prismaRepo.findById, "function");
    assert.equal(typeof prismaRepo.findBySlug, "function");
    assert.equal(typeof prismaRepo.createPipeline, "function");
    assert.equal(
      typeof prismaRepo.updatePipelineWithOptimisticLock,
      "function",
    );
    assert.equal(typeof prismaRepo.recordUsageEvent, "function");
    assert.equal(typeof prismaRepo.cascadeDeletePipeline, "function");
  });

  it("enforces fail-closed auth: 401 unauthenticated, 403 spoofed header, 403 cross-tenant token, 403 insufficient role", async () => {
    const unauthReq = new Request(
      "https://example.com/api/v2/docusend_papermaker/pitch-publish-pipeline?teamId=team_a",
    );
    const unauthRes = await handleGetPitchPublish(unauthReq, {
      service,
      authDeps: createTestAuthDeps({ sessionUserId: null }),
    });
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    const spoofReq = new Request(
      "https://example.com/api/v2/docusend_papermaker/pitch-publish-pipeline?teamId=team_a",
      { headers: { "x-tenant-id": "team_evil" } },
    );
    const spoofRes = await handleGetPitchPublish(spoofReq, deps);
    assert.equal(spoofRes.status, 403);

    const crossTenantReq = new Request(
      "https://example.com/api/v2/docusend_papermaker/pitch-publish-pipeline?teamId=team_a",
      { headers: { authorization: "Bearer tok_team_b" } },
    );
    const crossTenantRes = await handleGetPitchPublish(crossTenantReq, {
      service,
      authDeps: createTestAuthDeps({
        validToken: "tok_team_b",
        tokenTeamId: "team_b",
        teamId: "team_a",
      }),
    });
    assert.equal(crossTenantRes.status, 403);

    const memberPostReq = new Request(
      "https://example.com/api/v2/docusend_papermaker/pitch-publish-pipeline",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_a",
          dataroomId: "dr_1",
          title: "Deck",
          bundlePayload: "slides-v1",
        }),
      },
    );
    const memberPostRes = await handlePostPitchPublish(memberPostReq, {
      service,
      authDeps: createTestAuthDeps({ teamId: "team_a", role: "MEMBER" }),
    });
    assert.equal(memberPostRes.status, 403);
  });

  it("returns 400 on Zod validation failures", async () => {
    const req = new Request(
      "https://example.com/api/v2/docusend_papermaker/pitch-publish-pipeline",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_a",
          dataroomId: "dr_1",
          title: "Bad Slug Deck",
          linkSlug: "INVALID SLUG!",
          bundlePayload: "",
        }),
      },
    );
    const res = await handlePostPitchPublish(req, deps);
    assert.equal(res.status, 400);
    const json = await res.json();
    assert.equal(json.error.code, "VALIDATION_ERROR");
  });

  it("returns 500 EnvConfigError when all signing secrets are missing", async () => {
    delete process.env.PITCH_PUBLISH_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;

    const req = new Request(
      "https://example.com/api/v2/docusend_papermaker/pitch-publish-pipeline",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_a",
          dataroomId: "dr_1",
          title: "Secret Check",
          bundlePayload: "v1-payload",
        }),
      },
    );
    const res = await handlePostPitchPublish(req, deps);
    assert.equal(res.status, 500);
    const json = await res.json();
    assert.equal(json.error.code, "ENV_CONFIG_ERROR");
  });

  it("preserves immutable linkSlug across atomic swap and verified rollback with SHA-256 checksums, R38 teaser, CloudEvents 1.0, and SSE", async () => {
    const pubReq = new Request(
      "https://example.com/api/v2/docusend_papermaker/pitch-publish-pipeline",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": "idem-pub-1",
        },
        body: JSON.stringify({
          teamId: "team_a",
          dataroomId: "dr_seed",
          title: "Series A Deck",
          linkSlug: "series-a-deck",
          sourceTool: "PRESENTON",
          bundlePayload: "bundle-v1-content",
          teaserHighlight: "3.2x YoY ARR growth",
        }),
      },
    );
    const pubRes = await handlePostPitchPublish(pubReq, deps);
    assert.equal(pubRes.status, 201);
    const pubJson = await pubRes.json();
    const pipelineId = pubJson.pipeline.id as string;
    const v1Checksum = computeBundleChecksumHex("bundle-v1-content");
    assert.equal(pubJson.pipeline.linkSlug, "series-a-deck");
    assert.equal(pubJson.pipeline.activeRevision, 1);
    assert.equal(pubJson.pipeline.bundleChecksumHex, v1Checksum);
    assert.ok(pubJson.pipeline.teaserSummary.startsWith("[R38]"));
    assert.equal(pubJson.cloudEvent.specversion, "1.0");
    assert.equal(pubJson.idempotentReplay, false);

    // Idempotent replay returns 200 without duplicating pipeline
    const replayRes = await handlePostPitchPublish(
      new Request(
        "https://example.com/api/v2/docusend_papermaker/pitch-publish-pipeline",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": "idem-pub-1",
          },
          body: JSON.stringify({
            teamId: "team_a",
            dataroomId: "dr_seed",
            title: "Series A Deck",
            linkSlug: "series-a-deck",
            bundlePayload: "bundle-v1-content",
          }),
        },
      ),
      deps,
    );
    assert.equal(replayRes.status, 200);
    const replayJson = await replayRes.json();
    assert.equal(replayJson.idempotentReplay, true);
    assert.equal(replayJson.pipeline.id, pipelineId);

    // Atomic swap via SSE stream preserves linkSlug and increments activeRevision
    const swapReq = new Request(
      "https://example.com/api/v2/docusend_papermaker/pitch-publish-pipeline?stream=sse",
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
        },
        body: JSON.stringify({
          action: "ATOMIC_SWAP",
          teamId: "team_a",
          pipelineId,
          expectedVersion: 1,
          bundlePayload: "bundle-v2-content",
          teaserHighlight: "Updated Q4 cohort retention",
        }),
      },
    );
    const swapRes = await handlePatchPitchPublish(swapReq, deps);
    assert.equal(swapRes.status, 200);
    assert.ok(
      swapRes.headers.get("content-type")?.includes("text/event-stream"),
    );
    const sseText = await swapRes.text();
    assert.ok(sseText.includes("event: pipeline.validated"));
    assert.ok(sseText.includes("event: pipeline.checksummed"));
    assert.ok(sseText.includes("event: pipeline.swapped"));
    assert.ok(sseText.includes("event: pipeline.complete"));

    const afterSwap = await service.getPipelineById("team_a", pipelineId);
    assert.equal(afterSwap.linkSlug, "series-a-deck");
    assert.equal(afterSwap.activeRevision, 2);
    assert.equal(afterSwap.version, 2);
    assert.equal(
      afterSwap.bundleChecksumHex,
      computeBundleChecksumHex("bundle-v2-content"),
    );

    // Stale optimistic lock version -> 409
    const staleSwapRes = await handlePatchPitchPublish(
      new Request(
        "https://example.com/api/v2/docusend_papermaker/pitch-publish-pipeline",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: "ATOMIC_SWAP",
            teamId: "team_a",
            pipelineId,
            expectedVersion: 1,
            bundlePayload: "bundle-v3-stale",
          }),
        },
      ),
      deps,
    );
    assert.equal(staleSwapRes.status, 409);

    // Rollback to Rev 1 preserves immutable linkSlug and restores v1 checksum
    const rbRes = await handlePatchPitchPublish(
      new Request(
        "https://example.com/api/v2/docusend_papermaker/pitch-publish-pipeline",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: "ROLLBACK",
            teamId: "team_a",
            pipelineId,
            expectedVersion: 2,
            targetRevision: 1,
          }),
        },
      ),
      deps,
    );
    assert.equal(rbRes.status, 200);
    const rbJson = await rbRes.json();
    assert.equal(rbJson.pipeline.linkSlug, "series-a-deck");
    assert.equal(rbJson.pipeline.activeRevision, 3);
    assert.equal(rbJson.pipeline.bundleChecksumHex, v1Checksum);
    assert.equal(rbJson.pipeline.status, "ROLLED_BACK");

    const history = rbJson.pipeline
      .revisionHistoryJson as PitchPublishRevisionEntry[];
    assert.equal(history.length, 3);
    assert.equal(history[2].restoredFromRevision, 1);
    assert.equal(
      verifyRevisionSignature(
        {
          teamId: "team_a",
          dataroomId: "dr_seed",
          linkSlug: "series-a-deck",
          revision: 3,
          bundleChecksumHex: v1Checksum,
          action: "ROLLBACK",
        },
        history[2].signatureHex,
        TEST_SECRET,
      ),
      true,
    );

    // Attempt to mutate linkSlug fails closed with 400
    const badSlugUpdate = await handlePatchPitchPublish(
      new Request(
        "https://example.com/api/v2/docusend_papermaker/pitch-publish-pipeline",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: "UPDATE_METADATA",
            teamId: "team_a",
            pipelineId,
            expectedVersion: rbJson.pipeline.version,
            linkSlug: "renamed-slug",
          }),
        },
      ),
      deps,
    );
    assert.equal(badSlugUpdate.status, 400);
  });

  it("enforces 429 rate limiting, 503 circuit breaker (5 fails / 30s), tenant isolation, and degraded mode", async () => {
    const tightLimiter = new TenantTokenBucketRateLimiter(2, 0.01);
    const breaker = new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    const guardedService = new PitchPublishPipelineService({
      repository: repo,
      rateLimiter: tightLimiter,
      circuitBreaker: breaker,
    });

    await guardedService.listPipelines("team_a");
    await guardedService.listPipelines("team_a");
    const limitedRes = await handleGetPitchPublish(
      new Request(
        "https://example.com/api/v2/docusend_papermaker/pitch-publish-pipeline?teamId=team_a",
      ),
      {
        service: guardedService,
        authDeps: createTestAuthDeps({ teamId: "team_a" }),
      },
    );
    assert.equal(limitedRes.status, 429);
    assert.ok(limitedRes.headers.get("retry-after"));

    // Tenant B is isolated from Tenant A's rate limit
    const teamBRes = await guardedService.listPipelines("team_b");
    assert.equal(teamBRes.pipelines.length, 0);

    // Trigger 5 failures inside 30s window -> circuit breaker opens (503) & degraded flag set
    for (let i = 0; i < 5; i += 1) {
      guardedService.recordUpstreamFailure("team_c");
    }
    assert.equal(guardedService.isTenantDegraded("team_c"), true);
    const cbRes = await handleGetPitchPublish(
      new Request(
        "https://example.com/api/v2/docusend_papermaker/pitch-publish-pipeline?teamId=team_c",
      ),
      {
        service: guardedService,
        authDeps: createTestAuthDeps({ teamId: "team_c" }),
      },
    );
    assert.equal(cbRes.status, 503);
  });

  it("performs cascading delete preventing resurrection and purges usage events", async () => {
    const created = await service.publishPipeline({
      teamId: "team_a",
      actorId: "user_admin_1",
      dataroomId: "dr_del",
      title: "Delete Me Deck",
      linkSlug: "delete-me-deck",
      bundlePayload: "payload-to-delete",
    });
    const eventsBefore = await repo.listUsageEventsByPipeline(
      "team_a",
      created.pipeline.id,
    );
    assert.equal(eventsBefore.length, 1);

    const delRes = await handleDeletePitchPublish(
      new Request(
        `https://example.com/api/v2/docusend_papermaker/pitch-publish-pipeline?teamId=team_a&pipelineId=${created.pipeline.id}&expectedVersion=${created.pipeline.version}`,
        { method: "DELETE" },
      ),
      deps,
    );
    assert.equal(delRes.status, 200);
    const delJson = await delRes.json();
    assert.equal(delJson.deleted, true);
    assert.equal(delJson.purgedUsageEvents, 1);

    const afterDelete = await repo.findById("team_a", created.pipeline.id, {
      includeDeleted: true,
    });
    assert.equal(afterDelete, null);

    const eventsAfter = await repo.listUsageEventsByPipeline(
      "team_a",
      created.pipeline.id,
    );
    assert.equal(eventsAfter.length, 0);
  });

  it("rejects rollback when revision HMAC signature is tampered", async () => {
    const created = await service.publishPipeline({
      teamId: "team_a",
      actorId: "user_admin_1",
      dataroomId: "dr_sec",
      title: "Integrity Deck",
      linkSlug: "integrity-deck",
      bundlePayload: "orig-payload",
    });
    const validSig = signRevisionEnvelope(
      {
        teamId: "team_a",
        dataroomId: "dr_sec",
        linkSlug: "integrity-deck",
        revision: 1,
        bundleChecksumHex: created.pipeline.bundleChecksumHex,
        action: "INITIAL_PUBLISH",
      },
      TEST_SECRET,
    );
    const history = created.pipeline
      .revisionHistoryJson as PitchPublishRevisionEntry[];
    assert.equal(history[0].signatureHex, validSig);

    // Tamper checksum in history
    const tampered = [{ ...history[0], bundleChecksumHex: "0".repeat(64) }];
    await repo.updatePipelineWithOptimisticLock(
      "team_a",
      created.pipeline.id,
      1,
      { revisionHistoryJson: tampered },
    );

    await assert.rejects(
      () =>
        service.rollbackRevision({
          teamId: "team_a",
          actorId: "user_admin_1",
          pipelineId: created.pipeline.id,
          expectedVersion: 2,
          targetRevision: 1,
        }),
      (err: unknown) => {
        return (
          err instanceof Error &&
          "httpStatus" in err &&
          (err as { httpStatus: number }).httpStatus === 409
        );
      },
    );
  });
});
