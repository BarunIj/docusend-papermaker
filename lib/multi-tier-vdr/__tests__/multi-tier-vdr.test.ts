import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  computeVdrChecksum,
  InMemoryMultiTierVdrRepository,
  MultiTierVdrService,
  VdrError,
  verifyVdrChecksum,
} from "../index";
import {
  handleDelete,
  handleGet,
  handlePatch,
  handlePost,
  type VdrHandlerDeps,
} from "../../../app/api/v2/docusend_papermaker/multi-tier-virtual-data-rooms-vdr/handlers";
import { type AuthDependencies } from "../../api/v2/docusend-auth";
import { EnvConfigError } from "../../api/v2/docusend-env";

const TEST_SECRET = "test-hmac-sha256-secret-key-f03-32bytes";
const BASE_URL =
  "https://app.docusend.local/api/v2/docusend_papermaker/multi-tier-virtual-data-rooms-vdr";

function createTestHarness() {
  const repository = new InMemoryMultiTierVdrRepository();
  const service = new MultiTierVdrService({
    repository,
    auditSecret: TEST_SECRET,
  });
  return { repository, service };
}

function createAuthDeps(options: {
  sessionUserId: string | null;
  memberships?: Record<
    string,
    { role: string; status: string; blockedAt: Date | null }
  >;
}): Partial<AuthDependencies> {
  const memberships = options.memberships ?? {};
  return {
    async getSessionUserId() {
      return options.sessionUserId;
    },
    async findRestrictedToken() {
      return null;
    },
    async findUserTeamMembership(userId: string, teamId: string) {
      return memberships[`${userId}:${teamId}`] ?? null;
    },
  };
}

describe("R35-F03 Multi-Tier Virtual Data Rooms (VDR)", () => {
  const SECRET_ENV_KEYS = [
    "VDR_AUDIT_HMAC_SECRET",
    "DOCUSEND_SIGNING_SECRET",
    "NEXTAUTH_SECRET",
  ] as const;
  let savedEnv: Record<string, string | undefined>;

  beforeEach(() => {
    savedEnv = {};
    for (const key of SECRET_ENV_KEYS) {
      savedEnv[key] = process.env[key];
    }
    process.env.VDR_AUDIT_HMAC_SECRET = TEST_SECRET;
  });

  afterEach(() => {
    for (const key of SECRET_ENV_KEYS) {
      const value = savedEnv[key];
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  it("creates a room with idempotency deduplication and verifies HMAC-SHA256 checksum", async () => {
    const { service } = createTestHarness();

    const first = await service.createRoom({
      teamId: "team-alpha",
      idempotencyKey: "idem-room-001",
      name: "Series A Data Room",
      tierLevel: "TIER_2",
      payload: { watermark: true, regions: ["us-east", "eu-west"] },
      createdByUserId: "user-admin-1",
    });

    assert.equal(first.idempotentReplay, false);
    assert.equal(first.checksumVerified, true);
    assert.equal(first.room.version, 1);
    assert.equal(first.room.lamportClock, 1);
    assert.match(first.room.auditChecksum, /^[0-9a-f]{64}$/);

    const replay = await service.createRoom({
      teamId: "team-alpha",
      idempotencyKey: "idem-room-001",
      name: "Series A Data Room",
      tierLevel: "TIER_2",
      payload: { watermark: true },
      createdByUserId: "user-admin-1",
    });

    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.room.id, first.room.id);

    const listed = await service.listRooms({ teamId: "team-alpha" });
    assert.equal(listed.length, 1);
  });

  it("computes deterministic HMAC-SHA256 checksums regardless of key order and rejects tampered signatures", () => {
    const payloadA = { b: 2, a: 1, nested: { y: "yes", x: "no" } };
    const payloadB = { nested: { x: "no", y: "yes" }, a: 1, b: 2 };

    const sigA = computeVdrChecksum(payloadA, TEST_SECRET);
    const sigB = computeVdrChecksum(payloadB, TEST_SECRET);

    assert.equal(sigA, sigB);
    assert.equal(verifyVdrChecksum(payloadA, sigA, TEST_SECRET), true);

    const tamperedSig = (sigA.startsWith("a") ? "b" : "a") + sigA.slice(1);
    assert.equal(verifyVdrChecksum(payloadA, tamperedSig, TEST_SECRET), false);
    assert.equal(
      verifyVdrChecksum({ ...payloadA, a: 999 }, sigA, TEST_SECRET),
      false,
    );
  });

  it("rejects tampered room auditChecksum on read", async () => {
    const { repository, service } = createTestHarness();

    const { room } = await service.createRoom({
      teamId: "team-alpha",
      idempotencyKey: "idem-tamper-1",
      name: "Confidential Vault",
      tierLevel: "TIER_3",
      payload: { classification: "STRICT" },
      createdByUserId: "user-1",
    });

    repository.unsafeMutateRoomForTest(room.id, (stored) => {
      stored.payloadJson = { classification: "PUBLIC_LEAKED" };
    });

    await assert.rejects(
      () => service.getRoom("team-alpha", room.id),
      (err: unknown) => {
        assert.ok(err instanceof VdrError);
        assert.equal(err.code, "AUDIT_CHECKSUM_MISMATCH");
        assert.equal(err.httpStatus, 422);
        return true;
      },
    );
  });

  it("appends Lamport/vector-clock deltas monotonically and compacts snapshots deterministically", async () => {
    const { service } = createTestHarness();

    const { room } = await service.createRoom({
      teamId: "team-alpha",
      idempotencyKey: "idem-delta-1",
      name: "M&A Room",
      tierLevel: "TIER_2",
      payload: { ndaRequired: true },
      createdByUserId: "user-1",
      actorNodeId: "node-us",
    });

    const d1 = await service.appendDelta({
      teamId: "team-alpha",
      roomId: room.id,
      actorNodeId: "node-eu",
      delta: { folderCount: 4, permissions: { legal: "read" } },
      incomingLamportClock: 5,
      incomingVectorClock: { "node-eu": 2 },
    });

    assert.equal(d1.room.lamportClock, 6);
    assert.equal(d1.delta.vectorClockJson["node-us"], 1);
    assert.equal(d1.delta.vectorClockJson["node-eu"], 3);

    const d2 = await service.appendDelta({
      teamId: "team-alpha",
      roomId: room.id,
      actorNodeId: "node-us",
      delta: { permissions: { finance: "write" } },
    });

    assert.equal(d2.room.lamportClock, 7);
    assert.equal(d2.delta.vectorClockJson["node-us"], 2);
    assert.equal(d2.delta.vectorClockJson["node-eu"], 3);

    const compacted = await service.compactDeltas({
      teamId: "team-alpha",
      roomId: room.id,
      actorNodeId: "node-compactor",
    });

    assert.equal(compacted.compactedCount, 3);
    assert.equal(compacted.room.lamportClock, 8);
    assert.deepEqual(compacted.room.payloadJson, {
      ndaRequired: true,
      folderCount: 4,
      permissions: { legal: "read", finance: "write" },
    });
    assert.equal(compacted.snapshot.vectorClockJson["node-compactor"], 1);
    assert.equal(compacted.snapshot.vectorClockJson["node-eu"], 3);

    const activeDeltas = await service.listDeltas("team-alpha", room.id);
    assert.equal(activeDeltas.length, 1);
    assert.equal(activeDeltas[0].id, compacted.snapshot.id);
  });

  it("enforces optimistic locking with 409 VERSION_CONFLICT on stale expectedVersion", async () => {
    const { service } = createTestHarness();

    const { room } = await service.createRoom({
      teamId: "team-alpha",
      idempotencyKey: "idem-lock-1",
      name: "Lock Test Room",
      tierLevel: "TIER_1",
      createdByUserId: "user-1",
    });

    const updated = await service.updateRoom({
      teamId: "team-alpha",
      roomId: room.id,
      expectedVersion: 1,
      status: "FROZEN",
      actorUserId: "user-1",
    });
    assert.equal(updated.version, 2);
    assert.equal(updated.status, "FROZEN");

    await assert.rejects(
      () =>
        service.updateRoom({
          teamId: "team-alpha",
          roomId: room.id,
          expectedVersion: 1,
          status: "ARCHIVED",
          actorUserId: "user-1",
        }),
      (err: unknown) => {
        assert.ok(err instanceof VdrError);
        assert.equal(err.httpStatus, 409);
        assert.equal(err.code, "VERSION_CONFLICT");
        return true;
      },
    );
  });

  it("isolates per-tenant degraded mode so degrading tenant A does not affect tenant B", async () => {
    const { service } = createTestHarness();

    service.setTenantDegradedMode("team-a", true);
    assert.equal(service.isTenantDegraded("team-a"), true);
    assert.equal(service.isTenantDegraded("team-b"), false);

    await assert.rejects(
      () =>
        service.createRoom({
          teamId: "team-a",
          idempotencyKey: "idem-deg-a",
          name: "Blocked Tenant A Room",
          tierLevel: "TIER_1",
          createdByUserId: "user-a",
        }),
      (err: unknown) => {
        assert.ok(err instanceof VdrError);
        assert.equal(err.httpStatus, 503);
        assert.equal(err.code, "OWN03_PROVIDER_UNAVAILABLE");
        assert.ok(err.degradedFallback);
        assert.equal(err.degradedFallback.code, "OWN03_PROVIDER_UNAVAILABLE");
        assert.equal(err.degradedFallback.retryable, true);
        assert.equal(err.degradedFallback.degraded_fallback_used, true);
        assert.ok(err.degradedFallback.correlation_id.length > 0);
        return true;
      },
    );

    const tenantB = await service.createRoom({
      teamId: "team-b",
      idempotencyKey: "idem-ok-b",
      name: "Healthy Tenant B Room",
      tierLevel: "TIER_2",
      createdByUserId: "user-b",
    });
    assert.equal(tenantB.room.teamId, "team-b");
    assert.equal(tenantB.room.status, "ACTIVE");
  });

  it("enforces strict cross-tenant isolation on reads, updates, and deletes", async () => {
    const { service } = createTestHarness();

    const { room } = await service.createRoom({
      teamId: "team-alpha",
      idempotencyKey: "idem-iso-1",
      name: "Alpha Only",
      tierLevel: "TIER_3",
      createdByUserId: "user-alpha",
    });

    await assert.rejects(
      () => service.getRoom("team-beta", room.id),
      (err: unknown) => err instanceof VdrError && err.httpStatus === 404,
    );

    await assert.rejects(
      () =>
        service.updateRoom({
          teamId: "team-beta",
          roomId: room.id,
          expectedVersion: 1,
          name: "Hijacked",
          actorUserId: "user-beta",
        }),
      (err: unknown) => err instanceof VdrError && err.httpStatus === 404,
    );

    await assert.rejects(
      () => service.deleteRoom({ teamId: "team-beta", roomId: room.id }),
      (err: unknown) => err instanceof VdrError && err.httpStatus === 404,
    );

    const betaRooms = await service.listRooms({ teamId: "team-beta" });
    assert.equal(betaRooms.length, 0);
  });

  it("cascades delete to purge room and all deltas without resurrection", async () => {
    const { service } = createTestHarness();

    const { room } = await service.createRoom({
      teamId: "team-alpha",
      idempotencyKey: "idem-del-1",
      name: "Ephemeral Room",
      tierLevel: "TIER_1",
      payload: { doc: "v1" },
      createdByUserId: "user-admin",
    });

    await service.appendDelta({
      teamId: "team-alpha",
      roomId: room.id,
      actorNodeId: "node-1",
      delta: { doc: "v2" },
    });

    const deleted = await service.deleteRoom({
      teamId: "team-alpha",
      roomId: room.id,
    });
    assert.equal(deleted.deleted, true);
    assert.equal(deleted.purgedDeltaCount, 2);

    await assert.rejects(
      () => service.getRoom("team-alpha", room.id),
      (err: unknown) => err instanceof VdrError && err.httpStatus === 404,
    );

    await assert.rejects(
      () =>
        service.listDeltas("team-alpha", room.id, { includeCompacted: true }),
      (err: unknown) => err instanceof VdrError && err.httpStatus === 404,
    );

    const recreated = await service.createRoom({
      teamId: "team-alpha",
      idempotencyKey: "idem-del-1",
      name: "Fresh Room",
      tierLevel: "TIER_1",
      payload: { fresh: true },
      createdByUserId: "user-admin",
    });
    assert.notEqual(recreated.room.id, room.id);
    assert.equal(recreated.idempotentReplay, false);
    const freshDeltas = await service.listDeltas(
      "team-alpha",
      recreated.room.id,
      { includeCompacted: true },
    );
    assert.equal(freshDeltas.length, 1);
  });

  it("supports authorized API POST (201), GET (200), PATCH (200), and DELETE (200) with Cache-Control: no-store", async () => {
    const { service } = createTestHarness();
    const deps: VdrHandlerDeps = {
      service,
      authDeps: createAuthDeps({
        sessionUserId: "admin-1",
        memberships: {
          "admin-1:team-alpha": {
            role: "ADMIN",
            status: "ACTIVE",
            blockedAt: null,
          },
        },
      }),
    };

    const createReq = new Request(`${BASE_URL}?teamId=team-alpha`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "api-idem-1",
      },
      body: JSON.stringify({
        name: "Boardroom VDR",
        tierLevel: "TIER_3",
        payload: { encrypted: true },
      }),
    });
    const createRes = await handlePost(createReq, deps);
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("cache-control"), "no-store");
    const createJson = (await createRes.json()) as {
      room: { id: string; version: number };
    };
    assert.equal(createJson.room.version, 1);

    const getRes = await handleGet(
      new Request(
        `${BASE_URL}?teamId=team-alpha&roomId=${encodeURIComponent(createJson.room.id)}`,
      ),
      deps,
    );
    assert.equal(getRes.status, 200);
    assert.equal(getRes.headers.get("cache-control"), "no-store");

    const patchRes = await handlePatch(
      new Request(`${BASE_URL}?teamId=team-alpha`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          roomId: createJson.room.id,
          expectedVersion: 1,
          status: "FROZEN",
        }),
      }),
      deps,
    );
    assert.equal(patchRes.status, 200);
    const patchJson = (await patchRes.json()) as {
      room: { version: number; status: string };
    };
    assert.equal(patchJson.room.version, 2);
    assert.equal(patchJson.room.status, "FROZEN");

    const stalePatchRes = await handlePatch(
      new Request(`${BASE_URL}?teamId=team-alpha`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          roomId: createJson.room.id,
          expectedVersion: 1,
          status: "ARCHIVED",
        }),
      }),
      deps,
    );
    assert.equal(stalePatchRes.status, 409);

    const deleteRes = await handleDelete(
      new Request(
        `${BASE_URL}?teamId=team-alpha&roomId=${encodeURIComponent(createJson.room.id)}`,
        { method: "DELETE" },
      ),
      deps,
    );
    assert.equal(deleteRes.status, 200);
  });

  it("returns 401 on unauthenticated API requests", async () => {
    const { service } = createTestHarness();
    const deps: VdrHandlerDeps = {
      service,
      authDeps: createAuthDeps({ sessionUserId: null }),
    };

    const res = await handleGet(
      new Request(`${BASE_URL}?teamId=team-alpha`),
      deps,
    );
    assert.equal(res.status, 401);
    assert.equal(res.headers.get("cache-control"), "no-store");
  });

  it("returns 403 when spoofed identity headers are supplied", async () => {
    const { service } = createTestHarness();
    const deps: VdrHandlerDeps = {
      service,
      authDeps: createAuthDeps({
        sessionUserId: "admin-1",
        memberships: {
          "admin-1:team-alpha": {
            role: "ADMIN",
            status: "ACTIVE",
            blockedAt: null,
          },
        },
      }),
    };

    for (const [headerName, headerVal] of [
      ["x-tenant-id", "team-alpha"],
      ["x-actor-roles", "ADMIN"],
      ["x-actor-permissions", "vdr:write"],
      ["x-actor-id", "admin-1"],
    ]) {
      const res = await handleGet(
        new Request(`${BASE_URL}?teamId=team-alpha`, {
          headers: { [headerName]: headerVal },
        }),
        deps,
      );
      assert.equal(res.status, 403);
      const body = (await res.json()) as { code: string };
      assert.equal(body.code, "SPOOFED_AUTH_HEADER_REJECTED");
    }
  });

  it("returns 403 on MEMBER write downgrade and MANAGER delete downgrade", async () => {
    const { service } = createTestHarness();
    const memberDeps: VdrHandlerDeps = {
      service,
      authDeps: createAuthDeps({
        sessionUserId: "member-1",
        memberships: {
          "member-1:team-alpha": {
            role: "MEMBER",
            status: "ACTIVE",
            blockedAt: null,
          },
        },
      }),
    };

    const memberGet = await handleGet(
      new Request(`${BASE_URL}?teamId=team-alpha`),
      memberDeps,
    );
    assert.equal(memberGet.status, 200);

    const memberPost = await handlePost(
      new Request(`${BASE_URL}?teamId=team-alpha`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          idempotencyKey: "member-blocked",
          name: "Forbidden Room",
          tierLevel: "TIER_1",
        }),
      }),
      memberDeps,
    );
    assert.equal(memberPost.status, 403);

    const memberPatch = await handlePatch(
      new Request(`${BASE_URL}?teamId=team-alpha`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          roomId: "vdr_any",
          expectedVersion: 1,
          status: "FROZEN",
        }),
      }),
      memberDeps,
    );
    assert.equal(memberPatch.status, 403);

    const managerDeps: VdrHandlerDeps = {
      service,
      authDeps: createAuthDeps({
        sessionUserId: "manager-1",
        memberships: {
          "manager-1:team-alpha": {
            role: "MANAGER",
            status: "ACTIVE",
            blockedAt: null,
          },
        },
      }),
    };

    const managerDelete = await handleDelete(
      new Request(`${BASE_URL}?teamId=team-alpha&roomId=vdr_any`, {
        method: "DELETE",
      }),
      managerDeps,
    );
    assert.equal(managerDelete.status, 403);
  });

  it("fails closed with EnvConfigError when no explicit auditSecret or env secret is configured", () => {
    delete process.env.VDR_AUDIT_HMAC_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;

    const repository = new InMemoryMultiTierVdrRepository();
    assert.throws(
      () => new MultiTierVdrService({ repository }),
      (err: unknown) =>
        err instanceof EnvConfigError &&
        err.code === "ENV_CONFIG_ERROR" &&
        err.httpStatus === 500,
    );
  });
});
