import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  InMemoryNdaRoomUnlockRepository,
  NdaRoomUnlockService,
  PrismaNdaRoomUnlockRepository,
  sha256Hex,
  verifyHmacSignature,
  type PrismaNdaRoomUnlockClient,
} from "@/lib/nda-room-unlock";
import { createNdaRoomUnlockHandlers } from "@/app/api/v2/docusend_papermaker/nda-room-unlock/handlers";

const TEST_SECRET = "test_nda_room_unlock_secret_32_bytes_ok";

function makeAuthDeps(opts?: {
  userId?: string | null;
  role?: string;
  status?: string;
  blockedAt?: Date | null;
  membershipTeamId?: string;
}) {
  const userId = opts?.userId === undefined ? "user_1" : opts.userId;
  return {
    getSessionUserId: async () => userId,
    findRestrictedToken: async () => null,
    findUserTeamMembership: async (uid: string, teamId: string) => {
      if (!userId || uid !== userId) return null;
      if (opts?.membershipTeamId && teamId !== opts.membershipTeamId) {
        return null;
      }
      return {
        role: opts?.role ?? "ADMIN",
        status: opts?.status ?? "ACTIVE",
        blockedAt: opts?.blockedAt ?? null,
      };
    },
  };
}

describe("R35-F67 Automated NDA Clickwrap-to-Room Unlock", () => {
  const originalEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of [
      "NDA_ROOM_UNLOCK_SECRET",
      "DOCUSEND_SIGNING_SECRET",
      "NEXTAUTH_SECRET",
    ]) {
      originalEnv[key] = process.env[key];
      process.env[key] =
        key === "NDA_ROOM_UNLOCK_SECRET" ? TEST_SECRET : undefined;
    }
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("calls prisma.ndaRoomUnlockGate and prisma.ndaRoomUnlockUsageEvent directly in PrismaNdaRoomUnlockRepository", async () => {
    const calls: string[] = [];
    const now = new Date();
    const gateRow = {
      id: "gate_prisma_1",
      teamId: "team_a",
      dataroomId: "dr_1",
      ndaTemplateHash: sha256Hex("template-v1"),
      requiredQuorum: 2,
      signedCount: 0,
      status: "PENDING_QUORUM",
      complianceStandard: "ESIGN_EIDAS",
      signersJson: [],
      redlineFindingsJson: [],
      aclGrantTokenHash: null,
      unlockedAt: null,
      idempotencyKey: "idem_1",
      version: 1,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    };

    const mockPrisma: PrismaNdaRoomUnlockClient = {
      ndaRoomUnlockGate: {
        findFirst: async () => {
          calls.push("ndaRoomUnlockGate.findFirst");
          return gateRow;
        },
        findMany: async () => {
          calls.push("ndaRoomUnlockGate.findMany");
          return [gateRow];
        },
        create: async () => {
          calls.push("ndaRoomUnlockGate.create");
          return gateRow;
        },
        updateMany: async () => {
          calls.push("ndaRoomUnlockGate.updateMany");
          return { count: 1 };
        },
        deleteMany: async () => {
          calls.push("ndaRoomUnlockGate.deleteMany");
          return { count: 1 };
        },
      },
      ndaRoomUnlockUsageEvent: {
        findFirst: async () => {
          calls.push("ndaRoomUnlockUsageEvent.findFirst");
          return null;
        },
        findMany: async () => {
          calls.push("ndaRoomUnlockUsageEvent.findMany");
          return [];
        },
        create: async () => {
          calls.push("ndaRoomUnlockUsageEvent.create");
          return {
            id: "evt_1",
            teamId: "team_a",
            gateId: "gate_prisma_1",
            actorId: "user_1",
            eventType: "GATE_CREATED",
            units: 1,
            idempotencyKey: "create:idem_1",
            eventHash: sha256Hex("evt"),
            metadataJson: {},
            createdAt: now,
          };
        },
        deleteMany: async () => {
          calls.push("ndaRoomUnlockUsageEvent.deleteMany");
          return { count: 1 };
        },
      },
    };

    const repo = new PrismaNdaRoomUnlockRepository(mockPrisma);
    const created = await repo.createGate({
      teamId: "team_a",
      dataroomId: "dr_1",
      ndaTemplateHash: gateRow.ndaTemplateHash,
      requiredQuorum: 2,
      complianceStandard: "ESIGN_EIDAS",
      redlineFindings: [],
      idempotencyKey: "idem_1",
    });
    assert.equal(created.id, "gate_prisma_1");
    await repo.recordUsageEvent({
      teamId: "team_a",
      gateId: created.id,
      actorId: "user_1",
      eventType: "GATE_CREATED",
      units: 1,
      idempotencyKey: "create:idem_1",
      eventHash: sha256Hex("evt"),
      metadata: {},
    });
    await repo.deleteGateCascade("team_a", created.id);

    assert.ok(calls.includes("ndaRoomUnlockGate.create"));
    assert.ok(calls.includes("ndaRoomUnlockUsageEvent.create"));
    assert.ok(calls.includes("ndaRoomUnlockUsageEvent.deleteMany"));
    assert.ok(calls.includes("ndaRoomUnlockGate.deleteMany"));
  });

  it("enforces real requireTeamAuth returning 401 unauthenticated and 403 on spoofed headers or missing membership", async () => {
    const service = new NdaRoomUnlockService({
      repository: new InMemoryNdaRoomUnlockRepository(),
    });

    const unauthHandlers = createNdaRoomUnlockHandlers({
      getService: () => service,
      authDeps: makeAuthDeps({ userId: null }),
    });
    const res401 = await unauthHandlers.GET(
      new Request(
        "https://example.com/api/v2/docusend_papermaker/nda-room-unlock?teamId=team_a",
      ),
    );
    assert.equal(res401.status, 401);
    assert.equal(res401.headers.get("cache-control"), "no-store");

    const authHandlers = createNdaRoomUnlockHandlers({
      getService: () => service,
      authDeps: makeAuthDeps({ membershipTeamId: "team_other" }),
    });
    const resSpoofed = await authHandlers.GET(
      new Request(
        "https://example.com/api/v2/docusend_papermaker/nda-room-unlock?teamId=team_a",
        { headers: { "x-tenant-id": "team_a" } },
      ),
    );
    assert.equal(resSpoofed.status, 403);

    const resCrossTenant = await authHandlers.GET(
      new Request(
        "https://example.com/api/v2/docusend_papermaker/nda-room-unlock?teamId=team_a",
      ),
    );
    assert.equal(resCrossTenant.status, 403);
  });

  it("returns 400 on Zod validation failures", async () => {
    const service = new NdaRoomUnlockService({
      repository: new InMemoryNdaRoomUnlockRepository(),
    });
    const handlers = createNdaRoomUnlockHandlers({
      getService: () => service,
      authDeps: makeAuthDeps(),
    });

    const res = await handlers.POST(
      new Request(
        "https://example.com/api/v2/docusend_papermaker/nda-room-unlock",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            dataroomId: "",
            ndaTemplateHash: "abc",
            requiredQuorum: 0,
          }),
        },
      ),
    );
    assert.equal(res.status, 400);
    assert.equal(res.headers.get("cache-control"), "no-store");
  });

  it("enforces multi-signer quorum staying PENDING_QUORUM until reached, then unlocks with verified PKI/ACL hash and duplicate guard", async () => {
    const repo = new InMemoryNdaRoomUnlockRepository();
    const service = new NdaRoomUnlockService({ repository: repo });

    const created = await service.createGate({
      teamId: "team_a",
      actorId: "user_1",
      dataroomId: "dr_series_b",
      ndaTemplateHash: "NDA v2026 Standard Mutual",
      requiredQuorum: 2,
      redlineFindings: [
        {
          ruleId: "R38-INDEM-01",
          clause: "Section 8.2 Indemnification",
          severity: "MEDIUM",
          summary: "Mutual cap requested by counterparty.",
        },
      ],
    });
    assert.equal(created.gate.status, "PENDING_QUORUM");
    assert.equal(created.gate.redlineFindings.length, 1);

    const firstSign = await service.signGate({
      teamId: "team_a",
      actorId: "user_1",
      gateId: created.gate.id,
      expectedVersion: created.gate.version,
      signerEmail: "Alice@Example.com",
      signerFullName: "Alice Counsel",
      clickwrapAccepted: true,
    });
    assert.equal(firstSign.gate.status, "PENDING_QUORUM");
    assert.equal(firstSign.gate.signedCount, 1);
    assert.equal(firstSign.gate.aclGrantTokenHash, null);
    assert.equal(firstSign.issuedAclGrantToken, undefined);

    // Duplicate signer guard
    await assert.rejects(
      () =>
        service.signGate({
          teamId: "team_a",
          actorId: "user_1",
          gateId: created.gate.id,
          expectedVersion: firstSign.gate.version,
          signerEmail: "alice@example.com",
          signerFullName: "Alice Duplicate",
          clickwrapAccepted: true,
        }),
      (err: unknown) =>
        err instanceof Error &&
        (err as { httpStatus?: number }).httpStatus === 409,
    );

    const secondSign = await service.signGate({
      teamId: "team_a",
      actorId: "user_2",
      gateId: created.gate.id,
      expectedVersion: firstSign.gate.version,
      signerEmail: "bob@example.com",
      signerFullName: "Bob Partner",
      clickwrapAccepted: true,
    });
    assert.equal(secondSign.gate.status, "UNLOCKED");
    assert.equal(secondSign.gate.signedCount, 2);
    assert.ok(secondSign.issuedAclGrantToken);
    assert.equal(
      secondSign.gate.aclGrantTokenHash,
      sha256Hex(secondSign.issuedAclGrantToken!),
    );
    assert.equal(secondSign.cloudEvent?.specversion, "1.0");
    assert.equal(secondSign.cloudEvent?.type, "com.docusend.nda.room_unlocked");
    assert.ok(
      verifyHmacSignature(
        JSON.stringify({
          certificateId: secondSign.gate.signers[1].certificateId,
          teamId: "team_a",
          gateId: created.gate.id,
          dataroomId: "dr_series_b",
          ndaTemplateHash: created.gate.ndaTemplateHash,
          signerEmail: "bob@example.com",
          signerFullName: "Bob Partner",
          signedAt: secondSign.gate.signers[1].signedAt,
          complianceStandard: "ESIGN_EIDAS",
          signatureDigest: secondSign.gate.signers[1].signatureDigest,
        }),
        secondSign.gate.signers[1].certificateSignature,
        TEST_SECRET,
      ),
    );
  });

  it("deduplicates creates with Idempotency-Key and returns 409 on optimistic lock version mismatch", async () => {
    const repo = new InMemoryNdaRoomUnlockRepository();
    const service = new NdaRoomUnlockService({ repository: repo });

    const first = await service.createGate({
      teamId: "team_a",
      actorId: "user_1",
      dataroomId: "dr_1",
      ndaTemplateHash: "nda-hash-1",
      requiredQuorum: 1,
      idempotencyKey: "idem_key_unique",
    });
    const second = await service.createGate({
      teamId: "team_a",
      actorId: "user_1",
      dataroomId: "dr_1",
      ndaTemplateHash: "nda-hash-1",
      requiredQuorum: 1,
      idempotencyKey: "idem_key_unique",
    });
    assert.equal(first.gate.id, second.gate.id);
    assert.equal(second.deduplicated, true);

    await assert.rejects(
      () =>
        service.signGate({
          teamId: "team_a",
          actorId: "user_1",
          gateId: first.gate.id,
          expectedVersion: 99,
          signerEmail: "stale@example.com",
          signerFullName: "Stale User",
          clickwrapAccepted: true,
        }),
      (err: unknown) => (err as { httpStatus?: number }).httpStatus === 409,
    );
  });

  it("returns 429 when rate limit is exceeded and 503 when circuit breaker opens after 5 failures", async () => {
    const rateLimiter = new TenantTokenBucketRateLimiter(1, 0.001);
    const rateLimitedService = new NdaRoomUnlockService({
      repository: new InMemoryNdaRoomUnlockRepository(),
      rateLimiter,
    });
    await rateLimitedService.listGates("team_rl");
    await assert.rejects(
      () => rateLimitedService.listGates("team_rl"),
      (err: unknown) => (err as { httpStatus?: number }).httpStatus === 429,
    );

    const failingRepo = new InMemoryNdaRoomUnlockRepository();
    failingRepo.listGates = async () => {
      throw new Error("DB connection reset");
    };
    const breaker = new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    const breakerService = new NdaRoomUnlockService({
      repository: failingRepo,
      circuitBreaker: breaker,
    });

    for (let i = 0; i < 5; i++) {
      await assert.rejects(
        () => breakerService.listGates("team_cb"),
        (err: unknown) => (err as { httpStatus?: number }).httpStatus === 503,
      );
    }
    assert.equal(breaker.isOpen("team_cb"), true);
    assert.equal(breakerService.isDegraded("team_cb"), true);
  });

  it("fails closed with EnvConfigError (500) when signing secrets are missing", async () => {
    delete process.env.NDA_ROOM_UNLOCK_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;

    const service = new NdaRoomUnlockService({
      repository: new InMemoryNdaRoomUnlockRepository(),
    });
    await assert.rejects(
      () =>
        service.createGate({
          teamId: "team_a",
          actorId: "user_1",
          dataroomId: "dr_1",
          ndaTemplateHash: "nda-hash",
          requiredQuorum: 1,
        }),
      (err: unknown) => err instanceof EnvConfigError && err.httpStatus === 500,
    );
  });

  it("cascades delete to usage events and prevents resurrection", async () => {
    const repo = new InMemoryNdaRoomUnlockRepository();
    const service = new NdaRoomUnlockService({ repository: repo });

    const created = await service.createGate({
      teamId: "team_a",
      actorId: "user_1",
      dataroomId: "dr_del",
      ndaTemplateHash: "nda-delete-test",
      requiredQuorum: 1,
      idempotencyKey: "idem_del",
    });
    const beforeEvents = await service.listUsageEvents(
      "team_a",
      created.gate.id,
    );
    assert.equal(beforeEvents.length, 1);

    const deleted = await service.deleteGate("team_a", created.gate.id);
    assert.equal(deleted, true);

    await assert.rejects(
      () => service.getGate("team_a", created.gate.id),
      (err: unknown) => (err as { httpStatus?: number }).httpStatus === 404,
    );
    const afterEvents = await service.listUsageEvents(
      "team_a",
      created.gate.id,
    );
    assert.equal(afterEvents.length, 0);

    const recreated = await service.createGate({
      teamId: "team_a",
      actorId: "user_1",
      dataroomId: "dr_del",
      ndaTemplateHash: "nda-delete-test",
      requiredQuorum: 1,
      idempotencyKey: "idem_del",
    });
    assert.notEqual(recreated.gate.id, created.gate.id);
    assert.equal(recreated.deduplicated, false);
  });
});
