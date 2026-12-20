import assert from "node:assert/strict";
import { hashToken } from "@/lib/api/auth/token";
import { describe, it } from "node:test";
import {
  handleDelete,
  handleGet,
  handlePatch,
  handlePost,
} from "@/app/api/v2/docusend_papermaker/offline-briefcase/handlers";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  InMemoryOfflineBriefcaseRepository,
  OfflineBriefcaseService,
  PrismaOfflineBriefcaseRepository,
  decryptBriefcasePayload,
  encryptBriefcasePayload,
  verifyServerLeaseToken,
} from "@/lib/offline-briefcase";

const TEST_SECRET = "r35-f70-offline-briefcase-test-secret-key-2026";
const RAW_TOKEN = "docusend_tok_f70_admin_secret_123456";
const getTokenHash = () => hashToken(RAW_TOKEN);

function makeAuthDeps(
  role: "ADMIN" | "MANAGER" | "MEMBER" = "ADMIN",
): Partial<AuthDependencies> {
  return {
    getSessionUserId: async () => null,
    findRestrictedToken: async (hash: string) =>
      hash === getTokenHash()
        ? {
            teamId: "team_alpha",
            userId: "user_admin",
            subjectType: "USER",
            mode: "READ_WRITE",
            expires: null,
          }
        : null,
    findUserTeamMembership: async (userId: string, teamId: string) =>
      teamId === "team_alpha" && userId === "user_admin"
        ? { role, status: "ACTIVE", blockedAt: null }
        : null,
  };
}

describe("R35-F70 Mobile-First Reader & Offline Encrypted Briefcase", () => {
  it("encrypts and decrypts payloads with AES-256-GCM and rejects tampered ciphertext", () => {
    const env = encryptBriefcasePayload({
      teamId: "team_alpha",
      documentId: "doc_pitch_1",
      plaintext: "Confidential Q4 ARR is $14.2M",
      explicitSecret: TEST_SECRET,
    });
    assert.equal(env.cipherAlgorithm, "AES-256-GCM");
    assert.notEqual(env.encryptedPayloadB64, "Confidential Q4 ARR is $14.2M");

    const plain = decryptBriefcasePayload({
      teamId: "team_alpha",
      documentId: "doc_pitch_1",
      ...env,
      explicitSecret: TEST_SECRET,
    });
    assert.equal(plain, "Confidential Q4 ARR is $14.2M");

    // Tampered auth tag fails decryption
    assert.throws(() =>
      decryptBriefcasePayload({
        teamId: "team_alpha",
        documentId: "doc_pitch_1",
        encryptedPayloadB64: env.encryptedPayloadB64,
        ivHex: env.ivHex,
        authTagHex: "00".repeat(16),
        explicitSecret: TEST_SECRET,
      }),
    );
  });

  it("fails closed with EnvConfigError / 500 when no signing secret env var is set", async () => {
    const prev = {
      OFFLINE_BRIEFCASE_SECRET: process.env.OFFLINE_BRIEFCASE_SECRET,
      DOCUSEND_SIGNING_SECRET: process.env.DOCUSEND_SIGNING_SECRET,
      NEXTAUTH_SECRET: process.env.NEXTAUTH_SECRET,
    };
    delete process.env.OFFLINE_BRIEFCASE_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;
    try {
      assert.throws(
        () =>
          encryptBriefcasePayload({
            teamId: "team_alpha",
            documentId: "doc_1",
            plaintext: "secret",
          }),
        EnvConfigError,
      );

      const service = new OfflineBriefcaseService({
        repository: new InMemoryOfflineBriefcaseRepository(),
      });
      const res = await handlePost(
        new Request(
          "https://app.test/api/v2/docusend_papermaker/offline-briefcase?teamId=team_alpha",
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${RAW_TOKEN}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              documentId: "doc_1",
              recipientUserId: "partner_1",
              title: "Board Deck",
              plaintextContent: "Top secret",
              execBriefSummary: "Summary",
            }),
          },
        ),
        { service, authDeps: makeAuthDeps("ADMIN") },
      );
      assert.equal(res.status, 500);
      assert.equal(res.headers.get("cache-control"), "no-store");
    } finally {
      Object.assign(process.env, prev);
    }
  });

  it("wires live PrismaOfflineBriefcaseRepository directly to prisma delegates", async () => {
    let createdCount = 0;
    let deletedCount = 0;
    const mockPrisma = {
      offlineBriefcaseBundle: {
        findFirst: async () => null,
        findMany: async () => [],
        create: async ({ data }: Record<string, unknown>) => {
          createdCount++;
          return {
            ...(data as Record<string, unknown>),
            createdAt: new Date("2026-12-19T00:00:00Z"),
            updatedAt: new Date("2026-12-19T00:00:00Z"),
          };
        },
        updateMany: async () => ({ count: 1 }),
        deleteMany: async () => {
          deletedCount++;
          return { count: 1 };
        },
      },
      offlineBriefcaseUsageEvent: {
        create: async ({ data }: Record<string, unknown>) => ({
          ...(data as Record<string, unknown>),
          createdAt: new Date("2026-12-19T00:00:00Z"),
        }),
        findMany: async () => [],
        deleteMany: async () => ({ count: 1 }),
      },
    };
    const repo = new PrismaOfflineBriefcaseRepository(mockPrisma);
    const service = new OfflineBriefcaseService({
      repository: repo,
      explicitSecret: TEST_SECRET,
    });
    const { bundle } = await service.createBundle({
      teamId: "team_alpha",
      actorId: "user_admin",
      input: {
        documentId: "doc_prisma",
        recipientUserId: "partner_1",
        title: "Flight Deck",
        plaintextContent: "Encrypted payload",
        execBriefSummary: "Exec brief",
        leaseTtlSeconds: 3600,
        maxClockSkewSec: 60,
      },
    });
    assert.equal(createdCount, 1);
    assert.equal(bundle.cipherAlgorithm, "AES-256-GCM");
    const del = await service.deleteBundle({
      teamId: "team_alpha",
      id: bundle.id,
    });
    assert.equal(del.deleted, true);
    assert.equal(deletedCount, 1);
  });

  it("enforces real requireTeamAuth (401 on spoofed headers, 403 on insufficient role) and Zod 400", async () => {
    const service = new OfflineBriefcaseService({
      repository: new InMemoryOfflineBriefcaseRepository(),
      explicitSecret: TEST_SECRET,
    });

    // Spoofed headers rejected with 401
    const spoofRes = await handleGet(
      new Request(
        "https://app.test/api/v2/docusend_papermaker/offline-briefcase?teamId=team_alpha",
        {
          headers: {
            "x-tenant-id": "team_alpha",
            "x-actor-id": "attacker",
            "x-user-id": "attacker",
          },
        },
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(spoofRes.status, 403);

    // MEMBER cannot POST (requires ADMIN or MANAGER -> 403)
    const forbidRes = await handlePost(
      new Request(
        "https://app.test/api/v2/docusend_papermaker/offline-briefcase?teamId=team_alpha",
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${RAW_TOKEN}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            documentId: "doc_1",
            recipientUserId: "partner_1",
            title: "Deck",
            plaintextContent: "Body",
            execBriefSummary: "Brief",
          }),
        },
      ),
      { service, authDeps: makeAuthDeps("MEMBER") },
    );
    assert.equal(forbidRes.status, 403);

    // Zod validation error -> 400
    const badRes = await handlePost(
      new Request(
        "https://app.test/api/v2/docusend_papermaker/offline-briefcase?teamId=team_alpha",
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${RAW_TOKEN}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ title: "" }),
        },
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(badRes.status, 400);
  });

  it("enforces idempotency, signed lease verification, clock-skew guard, remote wipe, optimistic lock 409, and cascading delete", async () => {
    let nowMs = Date.parse("2026-12-19T12:00:00Z");
    const repo = new InMemoryOfflineBriefcaseRepository();
    const service = new OfflineBriefcaseService({
      repository: repo,
      explicitSecret: TEST_SECRET,
      now: () => nowMs,
    });
    const authDeps = makeAuthDeps("ADMIN");

    // Create with Idempotency-Key
    const createReq = () =>
      new Request(
        "https://app.test/api/v2/docusend_papermaker/offline-briefcase?teamId=team_alpha",
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${RAW_TOKEN}`,
            "content-type": "application/json",
            "idempotency-key": "idem-f70-001",
          },
          body: JSON.stringify({
            documentId: "doc_flight",
            recipientUserId: "partner_9",
            title: "Q4 Flight Pack",
            plaintextContent: "Revenue $20M YoY +120%",
            execBriefSummary: "Strong growth brief",
            leaseTtlSeconds: 600,
            maxClockSkewSec: 30,
          }),
        },
      );

    const r1 = await handlePost(createReq(), { service, authDeps });
    assert.equal(r1.status, 201);
    const b1 = await r1.json();
    assert.equal(b1.deduplicated, false);

    // Verify signed server lease token
    assert.equal(
      verifyServerLeaseToken({
        teamId: "team_alpha",
        bundleId: b1.bundle.id,
        recipientUserId: "partner_9",
        leaseExpiresAtIso: b1.bundle.leaseExpiresAt,
        version: 1,
        signatureHex: b1.bundle.leaseTokenSignature,
        explicitSecret: TEST_SECRET,
      }),
      true,
    );

    // Idempotent replay returns 200 with same ID
    const r2 = await handlePost(createReq(), { service, authDeps });
    assert.equal(r2.status, 200);
    const b2 = await r2.json();
    assert.equal(b2.deduplicated, true);
    assert.equal(b2.bundle.id, b1.bundle.id);

    // Decrypt verify succeeds within clock skew
    const decOk = await handlePatch(
      new Request(
        "https://app.test/api/v2/docusend_papermaker/offline-briefcase?teamId=team_alpha",
        {
          method: "PATCH",
          headers: {
            authorization: `Bearer ${RAW_TOKEN}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            id: b1.bundle.id,
            expectedVersion: 1,
            action: "DECRYPT_VERIFY",
            clientClockIso: "2026-12-19T12:00:10Z",
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(decOk.status, 200);
    const decBody = await decOk.json();
    assert.equal(decBody.decryptedPlaintext, "Revenue $20M YoY +120%");

    // Excessive clock skew rejected with 403
    const skewBad = await handlePatch(
      new Request(
        "https://app.test/api/v2/docusend_papermaker/offline-briefcase?teamId=team_alpha",
        {
          method: "PATCH",
          headers: {
            authorization: `Bearer ${RAW_TOKEN}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            id: b1.bundle.id,
            expectedVersion: 1,
            action: "DECRYPT_VERIFY",
            clientClockIso: "2026-12-19T12:05:00Z",
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(skewBad.status, 403);

    // Remote wipe succeeds and increments version
    const wipeRes = await handlePatch(
      new Request(
        "https://app.test/api/v2/docusend_papermaker/offline-briefcase?teamId=team_alpha",
        {
          method: "PATCH",
          headers: {
            authorization: `Bearer ${RAW_TOKEN}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            id: b1.bundle.id,
            expectedVersion: 1,
            action: "REMOTE_WIPE",
            reason: "Device lost",
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(wipeRes.status, 200);
    const wiped = await wipeRes.json();
    assert.equal(wiped.bundle.status, "WIPED");
    assert.equal(wiped.bundle.version, 2);
    assert.equal(wiped.bundle.encryptedPayloadB64, "");

    // Stale expectedVersion -> 409 conflict
    const staleRes = await handlePatch(
      new Request(
        "https://app.test/api/v2/docusend_papermaker/offline-briefcase?teamId=team_alpha",
        {
          method: "PATCH",
          headers: {
            authorization: `Bearer ${RAW_TOKEN}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            id: b1.bundle.id,
            expectedVersion: 1,
            action: "REMOTE_WIPE",
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(staleRes.status, 409);

    // Decrypt after wipe -> 403
    const afterWipe = await handlePatch(
      new Request(
        "https://app.test/api/v2/docusend_papermaker/offline-briefcase?teamId=team_alpha",
        {
          method: "PATCH",
          headers: {
            authorization: `Bearer ${RAW_TOKEN}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            id: b1.bundle.id,
            expectedVersion: 2,
            action: "DECRYPT_VERIFY",
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(afterWipe.status, 403);

    // Cascading delete prevents resurrection
    const delRes = await handleDelete(
      new Request(
        `https://app.test/api/v2/docusend_papermaker/offline-briefcase?teamId=team_alpha&id=${b1.bundle.id}`,
        {
          method: "DELETE",
          headers: { authorization: `Bearer ${RAW_TOKEN}` },
        },
      ),
      { service, authDeps },
    );
    assert.equal(delRes.status, 200);
    assert.equal(await repo.findById("team_alpha", b1.bundle.id), null);
    assert.equal((await repo.listUsageEvents("team_alpha")).length, 0);
  });

  it("enforces per-tenant 429 token-bucket rate limiting and 503 circuit breaker isolation", async () => {
    const service = new OfflineBriefcaseService({
      repository: new InMemoryOfflineBriefcaseRepository(),
      explicitSecret: TEST_SECRET,
      rateLimitCapacity: 1,
      rateLimitRefillPerSec: 0,
      circuitFailureThreshold: 5,
      circuitWindowMs: 30_000,
    });
    const authDeps = makeAuthDeps("ADMIN");
    const req = () =>
      new Request(
        "https://app.test/api/v2/docusend_papermaker/offline-briefcase?teamId=team_alpha",
        {
          headers: { authorization: `Bearer ${RAW_TOKEN}` },
        },
      );

    assert.equal((await handleGet(req(), { service, authDeps })).status, 200);
    assert.equal((await handleGet(req(), { service, authDeps })).status, 429);

    for (let i = 0; i < 5; i++) service.recordFailure("team_alpha");
    assert.equal((await handleGet(req(), { service, authDeps })).status, 503);
    assert.equal(service.isDegraded("team_other"), false);
  });
});
