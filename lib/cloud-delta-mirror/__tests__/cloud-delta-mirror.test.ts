import assert from "node:assert/strict";
import { describe, it, beforeEach, afterEach } from "node:test";
import {
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import { createCloudDeltaMirrorHandlers } from "@/app/api/v2/docusend_papermaker/cloud-delta-mirror/handlers";
import {
  CloudDeltaMirrorService,
  EnvConfigError,
  InMemoryCloudDeltaMirrorRepository,
  PrismaCloudDeltaMirrorRepository,
  assertAcyclicDependencyGraph,
  computeDeltaManifestChecksumHex,
  computeExponentialBackoffDate,
  computeSha256Hex,
  resolveCloudDeltaMirrorSecret,
  validateOAuthScopes,
  verifyUsageEventHash,
} from "../index";

const TEST_SECRET = "test-cloud-delta-mirror-secret-0123456789";
const HASH_A = computeSha256Hex("snapshot-v1");
const HASH_B = computeSha256Hex("snapshot-v2");

function makeAuthDeps(overrides?: {
  userId?: string | null;
  role?: string;
  status?: string;
  blockedAt?: Date | null;
}) {
  const userId =
    overrides && "userId" in overrides ? (overrides.userId ?? null) : "user-1";
  return {
    getSessionUserId: async () => userId,
    findRestrictedToken: async () => null,
    findUserTeamMembership: async (_uid: string, teamId: string) =>
      teamId === "team-1" && userId
        ? {
            role: overrides?.role ?? "ADMIN",
            status: overrides?.status ?? "ACTIVE",
            blockedAt: overrides?.blockedAt ?? null,
          }
        : null,
  };
}

describe("R35-F75 Bulk S3/Google-Drive/SharePoint Delta Mirror", () => {
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    savedEnv.CLOUD_DELTA_MIRROR_SECRET = process.env.CLOUD_DELTA_MIRROR_SECRET;
    savedEnv.DOCUSEND_SIGNING_SECRET = process.env.DOCUSEND_SIGNING_SECRET;
    savedEnv.NEXTAUTH_SECRET = process.env.NEXTAUTH_SECRET;
    process.env.CLOUD_DELTA_MIRROR_SECRET = TEST_SECRET;
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("calls prisma.cloudDeltaMirrorJob and prisma.cloudDeltaMirrorUsageEvent directly", async () => {
    const calls: string[] = [];
    const nowIso = new Date().toISOString();
    const fakePrisma = {
      cloudDeltaMirrorJob: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          calls.push("job.create");
          return {
            id: "job-prisma-1",
            ...data,
            createdAt: nowIso,
            updatedAt: nowIso,
          };
        },
        findFirst: async () => {
          calls.push("job.findFirst");
          return null;
        },
        findMany: async () => {
          calls.push("job.findMany");
          return [];
        },
        updateMany: async () => {
          calls.push("job.updateMany");
          return { count: 1 };
        },
        deleteMany: async () => {
          calls.push("job.deleteMany");
          return { count: 1 };
        },
      },
      cloudDeltaMirrorUsageEvent: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          calls.push("usage.create");
          return { id: "evt-prisma-1", ...data, createdAt: nowIso };
        },
        findFirst: async () => {
          calls.push("usage.findFirst");
          return null;
        },
        findMany: async () => {
          calls.push("usage.findMany");
          return [];
        },
      },
    };

    const repo = new PrismaCloudDeltaMirrorRepository(fakePrisma);
    const job = await repo.createJob({
      teamId: "team-1",
      dataroomId: "dr-1",
      provider: "S3",
      sourceUri: "s3://bucket/path",
      oauthScopesJson: ["s3:GetObject"],
      status: "ACTIVE",
      lastChecksumHex: HASH_A,
      retryCount: 0,
      nextRetryAt: null,
      materialChangesJson: [],
      dependencyGraphJson: [],
      idempotencyKey: "idem-1",
      version: 1,
    });
    assert.equal(job.id, "job-prisma-1");

    await repo.appendUsageEvent({
      teamId: "team-1",
      jobId: job.id,
      actorId: "user-1",
      eventType: "JOB_CREATED",
      units: 1,
      idempotencyKey: "evt-idem-1",
      eventHash: HASH_B,
      metadataJson: {},
    });
    assert.equal(await repo.deleteJobCascade("team-1", job.id), true);
    assert.deepEqual(calls, ["job.create", "usage.create", "job.deleteMany"]);
  });

  it("enforces fail-closed EnvConfigError (500) when signing secrets are absent", async () => {
    delete process.env.CLOUD_DELTA_MIRROR_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;

    assert.throws(() => resolveCloudDeltaMirrorSecret(), EnvConfigError);

    const repo = new InMemoryCloudDeltaMirrorRepository();
    const service = new CloudDeltaMirrorService({ repository: repo });
    const handlers = createCloudDeltaMirrorHandlers({
      getService: () => service,
      authDeps: makeAuthDeps(),
    });

    const res = await handlers.POST(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/cloud-delta-mirror",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team-1",
            dataroomId: "dr-1",
            provider: "S3",
            sourceUri: "s3://bucket/prefix",
            oauthScopes: ["s3:GetObject"],
            lastChecksumHex: HASH_A,
          }),
        },
      ),
    );
    assert.equal(res.status, 500);
    assert.equal(res.headers.get("cache-control"), "no-store");
  });

  it("rejects unauthenticated (401), cross-tenant (403), and spoofed headers (403)", async () => {
    const repo = new InMemoryCloudDeltaMirrorRepository();
    const service = new CloudDeltaMirrorService({ repository: repo });

    const unauthHandlers = createCloudDeltaMirrorHandlers({
      getService: () => service,
      authDeps: makeAuthDeps({ userId: null }),
    });
    const res401 = await unauthHandlers.GET(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/cloud-delta-mirror?teamId=team-1",
      ),
    );
    assert.equal(res401.status, 401);

    const authHandlers = createCloudDeltaMirrorHandlers({
      getService: () => service,
      authDeps: makeAuthDeps({ userId: "user-1", role: "ADMIN" }),
    });
    const resCrossTenant = await authHandlers.GET(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/cloud-delta-mirror?teamId=team-2",
      ),
    );
    assert.equal(resCrossTenant.status, 403);

    const resSpoofed = await authHandlers.GET(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/cloud-delta-mirror?teamId=team-1",
        {
          headers: { "x-tenant-id": "team-1" },
        },
      ),
    );
    assert.equal(resSpoofed.status, 403);
  });

  it("returns 400 on Zod validation failure", async () => {
    const repo = new InMemoryCloudDeltaMirrorRepository();
    const service = new CloudDeltaMirrorService({ repository: repo });
    const handlers = createCloudDeltaMirrorHandlers({
      getService: () => service,
      authDeps: makeAuthDeps(),
    });

    const res = await handlers.POST(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/cloud-delta-mirror",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team-1",
            dataroomId: "dr-1",
            provider: "DROPBOX",
            sourceUri: "s3://bucket/file",
            oauthScopes: ["s3:GetObject"],
            lastChecksumHex: "not-a-sha256",
          }),
        },
      ),
    );
    assert.equal(res.status, 400);
  });

  it("rejects wildcard, admin, and write OAuth scopes with 403", async () => {
    assert.throws(() => validateOAuthScopes("S3", ["s3:*"]), {
      httpStatus: 403,
    });
    assert.throws(() => validateOAuthScopes("S3", ["s3:PutObject"]), {
      httpStatus: 403,
    });
    assert.throws(
      () =>
        validateOAuthScopes("GOOGLE_DRIVE", [
          "https://www.googleapis.com/auth/drive",
        ]),
      { httpStatus: 403 },
    );
    assert.throws(
      () => validateOAuthScopes("SHAREPOINT", ["Files.ReadWrite.All"]),
      {
        httpStatus: 403,
      },
    );
    assert.deepEqual(
      validateOAuthScopes("S3", ["s3:GetObject", "s3:ListBucket"]),
      ["s3:GetObject", "s3:ListBucket"],
    );

    const repo = new InMemoryCloudDeltaMirrorRepository();
    const service = new CloudDeltaMirrorService({ repository: repo });
    const handlers = createCloudDeltaMirrorHandlers({
      getService: () => service,
      authDeps: makeAuthDeps(),
    });
    const res = await handlers.POST(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/cloud-delta-mirror",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team-1",
            dataroomId: "dr-1",
            provider: "SHAREPOINT",
            sourceUri: "https://contoso.sharepoint.com/sites/deal",
            oauthScopes: ["Sites.FullControl.All"],
            lastChecksumHex: HASH_A,
          }),
        },
      ),
    );
    assert.equal(res.status, 403);
  });

  it("detects DFS DAG cycles (self-loop and multi-node) and rejects with 400", async () => {
    assert.throws(
      () => assertAcyclicDependencyGraph([{ from: "a", to: "a" }]),
      {
        httpStatus: 400,
      },
    );
    assert.throws(
      () =>
        assertAcyclicDependencyGraph([
          { from: "a", to: "b" },
          { from: "b", to: "c" },
          { from: "c", to: "a" },
        ]),
      { httpStatus: 400 },
    );
    assert.doesNotThrow(() =>
      assertAcyclicDependencyGraph([
        { from: "a", to: "b" },
        { from: "b", to: "c" },
      ]),
    );
  });

  it("performs SHA-256 delta sync with R38 flag, idempotency, HMAC ledger, and 409 optimistic lock", async () => {
    const repo = new InMemoryCloudDeltaMirrorRepository();
    const service = new CloudDeltaMirrorService({ repository: repo });
    const handlers = createCloudDeltaMirrorHandlers({
      getService: () => service,
      authDeps: makeAuthDeps(),
    });

    const manifestHash1 = computeDeltaManifestChecksumHex([
      { path: "a.pdf", content: "alpha" },
    ]);
    const manifestHash2 = computeDeltaManifestChecksumHex([
      { path: "a.pdf", content: "alpha-updated" },
    ]);

    const createRes = await handlers.POST(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/cloud-delta-mirror",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": "idem-create-1",
          },
          body: JSON.stringify({
            teamId: "team-1",
            dataroomId: "dr-1",
            provider: "GOOGLE_DRIVE",
            sourceUri: "gdrive://folder/123",
            oauthScopes: ["https://www.googleapis.com/auth/drive.readonly"],
            lastChecksumHex: manifestHash1,
            dependencyGraph: [{ from: "ingest", to: "mirror" }],
          }),
        },
      ),
    );
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as {
      job: { id: string; version: number };
      usageEvent: {
        teamId: string;
        jobId: string | null;
        actorId: string;
        eventType: string;
        units: number;
        idempotencyKey: string;
        metadataJson: Record<string, unknown>;
        eventHash: string;
      };
    };
    assert.equal(
      verifyUsageEventHash(
        {
          teamId: created.usageEvent.teamId,
          jobId: created.usageEvent.jobId,
          actorId: created.usageEvent.actorId,
          eventType: created.usageEvent.eventType,
          units: created.usageEvent.units,
          idempotencyKey: created.usageEvent.idempotencyKey,
          metadataJson: created.usageEvent.metadataJson,
        },
        created.usageEvent.eventHash,
        TEST_SECRET,
      ),
      true,
    );

    // Idempotent replay returns 200 and same job ID
    const replayRes = await handlers.POST(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/cloud-delta-mirror",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": "idem-create-1",
          },
          body: JSON.stringify({
            teamId: "team-1",
            dataroomId: "dr-1",
            provider: "GOOGLE_DRIVE",
            sourceUri: "gdrive://folder/123",
            oauthScopes: ["https://www.googleapis.com/auth/drive.readonly"],
            lastChecksumHex: manifestHash1,
          }),
        },
      ),
    );
    assert.equal(replayRes.status, 200);
    const replayed = (await replayRes.json()) as {
      job: { id: string };
      idempotentReplay: boolean;
    };
    assert.equal(replayed.idempotentReplay, true);
    assert.equal(replayed.job.id, created.job.id);

    // Delta sync produces R38 material change flag
    const patchRes = await handlers.PATCH(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/cloud-delta-mirror",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team-1",
            jobId: created.job.id,
            expectedVersion: 1,
            action: "DELTA_SYNC",
            nextChecksumHex: manifestHash2,
            filePath: "gdrive://folder/123/a.pdf",
          }),
        },
      ),
    );
    assert.equal(patchRes.status, 200);
    const patched = (await patchRes.json()) as {
      deltaDetected: boolean;
      materialChangeFlag: { flag: string };
      job: { version: number };
    };
    assert.equal(patched.deltaDetected, true);
    assert.equal(patched.materialChangeFlag.flag, "R38");
    assert.equal(patched.job.version, 2);

    // Stale expectedVersion triggers 409 optimistic lock conflict
    const conflictRes = await handlers.PATCH(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/cloud-delta-mirror",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team-1",
            jobId: created.job.id,
            expectedVersion: 1,
            action: "DELTA_SYNC",
            nextChecksumHex: manifestHash1,
          }),
        },
      ),
    );
    assert.equal(conflictRes.status, 409);
  });

  it("computes exponential backoff capped at 3600s and opens circuit breaker (503)", async () => {
    const t0 = 1_700_000_000_000;
    assert.equal(computeExponentialBackoffDate(1, t0).getTime(), t0 + 2_000);
    assert.equal(computeExponentialBackoffDate(3, t0).getTime(), t0 + 8_000);
    assert.equal(
      computeExponentialBackoffDate(20, t0).getTime(),
      t0 + 3_600_000,
    );

    const repo = new InMemoryCloudDeltaMirrorRepository();
    const service = new CloudDeltaMirrorService({
      repository: repo,
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
      now: () => t0,
    });
    const { job } = await service.createJob({
      teamId: "team-1",
      dataroomId: "dr-1",
      provider: "S3",
      sourceUri: "s3://bucket/data",
      oauthScopes: ["s3:GetObject"],
      lastChecksumHex: HASH_A,
      actorId: "user-1",
    });

    let version = job.version;
    for (let i = 1; i <= 5; i++) {
      const res = await service.patchJob({
        teamId: "team-1",
        jobId: job.id,
        expectedVersion: version,
        action: "RECORD_FAILURE",
        actorId: "user-1",
      });
      version = res.job.version;
      assert.equal(res.job.retryCount, i);
    }
    assert.equal(service.isTenantDegraded("team-1"), true);

    await assert.rejects(
      () =>
        service.createJob({
          teamId: "team-1",
          dataroomId: "dr-1",
          provider: "S3",
          sourceUri: "s3://bucket/another",
          oauthScopes: ["s3:GetObject"],
          lastChecksumHex: HASH_A,
          actorId: "user-1",
        }),
      { httpStatus: 503 },
    );
  });

  it("enforces per-tenant token bucket rate limit (429)", async () => {
    const repo = new InMemoryCloudDeltaMirrorRepository();
    const service = new CloudDeltaMirrorService({
      repository: repo,
      rateLimiter: new TenantTokenBucketRateLimiter(1, 0.01),
      now: () => 1_700_000_000_000,
    });
    const handlers = createCloudDeltaMirrorHandlers({
      getService: () => service,
      authDeps: makeAuthDeps(),
    });

    const first = await handlers.GET(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/cloud-delta-mirror?teamId=team-1",
      ),
    );
    assert.equal(first.status, 200);

    const second = await handlers.GET(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/cloud-delta-mirror?teamId=team-1",
      ),
    );
    assert.equal(second.status, 429);
    assert.ok(second.headers.get("retry-after"));
  });

  it("cascades delete and prevents resurrection", async () => {
    const repo = new InMemoryCloudDeltaMirrorRepository();
    const service = new CloudDeltaMirrorService({ repository: repo });
    const handlers = createCloudDeltaMirrorHandlers({
      getService: () => service,
      authDeps: makeAuthDeps(),
    });

    const { job } = await service.createJob({
      teamId: "team-1",
      dataroomId: "dr-1",
      provider: "SHAREPOINT",
      sourceUri: "https://contoso.sharepoint.com/sites/room",
      oauthScopes: ["Files.Read.All"],
      lastChecksumHex: HASH_A,
      actorId: "user-1",
    });

    const delRes = await handlers.DELETE(
      new Request(
        `http://localhost/api/v2/docusend_papermaker/cloud-delta-mirror?teamId=team-1&jobId=${encodeURIComponent(job.id)}`,
        { method: "DELETE" },
      ),
    );
    assert.equal(delRes.status, 200);

    // Subsequent GET returns 404 (no resurrection)
    const getAfter = await handlers.GET(
      new Request(
        `http://localhost/api/v2/docusend_papermaker/cloud-delta-mirror?teamId=team-1&jobId=${encodeURIComponent(job.id)}`,
      ),
    );
    assert.equal(getAfter.status, 404);

    // Job-scoped usage events were cascaded; only tombstone event with jobId=null remains
    const events = await repo.listUsageEvents("team-1");
    assert.equal(events.length, 1);
    assert.equal(events[0].jobId, null);
    assert.equal(events[0].eventType, "JOB_DELETED_CASCADE");
  });
});
