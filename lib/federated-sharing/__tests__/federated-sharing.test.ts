import assert from "node:assert/strict";
import test from "node:test";

import {
  handleDelete,
  handleGet,
  handlePatch,
  handlePost,
} from "@/app/api/v2/docusend_papermaker/federated-sharing/handlers";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  type CreateFederationLinkRecordData,
  EVENT_TYPE,
  FEATURE_ID,
  type FederatedSharingRepository,
  FederatedSharingService,
  type FederationLinkRecord,
  type ListFederationLinksFilter,
  type UpdateFederationLinkRecordData,
  computeFederationAuditChecksum,
  negotiateCapabilities,
  verifyFederationAuditChecksum,
} from "@/lib/federated-sharing";

const TEST_SECRET = "test-federation-signing-secret-32chars!";
const BASE_URL =
  "https://example.test/api/v2/docusend_papermaker/federated-sharing";

class InMemoryFederationRepository implements FederatedSharingRepository {
  public readonly rows = new Map<string, FederationLinkRecord>();
  public seq = 0;

  async listByTeam(
    filter: ListFederationLinksFilter,
  ): Promise<FederationLinkRecord[]> {
    const items = Array.from(this.rows.values()).filter((row) => {
      if (row.teamId !== filter.teamId) return false;
      if (filter.status && row.status !== filter.status) return false;
      if (
        filter.partnerOrgDomain &&
        row.partnerOrgDomain !== filter.partnerOrgDomain
      ) {
        return false;
      }
      return true;
    });
    return items.slice(0, filter.limit ?? 50);
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<FederationLinkRecord | null> {
    const row = this.rows.get(id);
    if (!row || row.teamId !== teamId) return null;
    return row;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<FederationLinkRecord | null> {
    for (const row of this.rows.values()) {
      if (row.teamId === teamId && row.idempotencyKey === idempotencyKey) {
        return row;
      }
    }
    return null;
  }

  async create(
    data: CreateFederationLinkRecordData,
  ): Promise<FederationLinkRecord> {
    this.seq += 1;
    const now = new Date();
    const record: FederationLinkRecord = {
      id: `link_${this.seq}`,
      teamId: data.teamId,
      idempotencyKey: data.idempotencyKey,
      partnerOrgDomain: data.partnerOrgDomain,
      negotiatedCaps: [...data.negotiatedCaps],
      handshakeLatencyMs: data.handshakeLatencyMs,
      status: data.status,
      version: data.version,
      auditChecksum: data.auditChecksum,
      payloadJson: { ...data.payloadJson },
      createdByUserId: data.createdByUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.rows.set(record.id, record);
    return record;
  }

  async updateWithOptimisticLock(params: {
    id: string;
    teamId: string;
    expectedVersion: number;
    data: UpdateFederationLinkRecordData;
  }): Promise<FederationLinkRecord | null> {
    const row = this.rows.get(params.id);
    if (
      !row ||
      row.teamId !== params.teamId ||
      row.version !== params.expectedVersion
    ) {
      return null;
    }
    const updated: FederationLinkRecord = {
      ...row,
      negotiatedCaps: [...params.data.negotiatedCaps],
      handshakeLatencyMs: params.data.handshakeLatencyMs,
      status: params.data.status,
      version: params.data.version,
      auditChecksum: params.data.auditChecksum,
      payloadJson: { ...params.data.payloadJson },
      updatedAt: new Date(),
    };
    this.rows.set(updated.id, updated);
    return updated;
  }

  async delete(teamId: string, id: string): Promise<boolean> {
    const row = this.rows.get(id);
    if (!row || row.teamId !== teamId) return false;
    return this.rows.delete(id);
  }
}

function makeAuthDeps(overrides?: Partial<AuthDependencies>): AuthDependencies {
  return {
    getSessionUserId: async () => "user_admin_1",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async (_userId, teamId) => {
      if (teamId === "team_alpha" || teamId === "team_beta") {
        return { role: "ADMIN", status: "ACTIVE", blockedAt: null };
      }
      return null;
    },
    ...(overrides ?? {}),
  };
}

test("negotiateCapabilities computes sorted intersection and enforces <50ms SLA", () => {
  const ok = negotiateCapabilities(
    ["dataroom.share.read", "audit.stream.v1", "marketplace.catalog.read"],
    ["MARKETPLACE.CATALOG.READ", "dataroom.share.read", "other.cap"],
    24,
  );
  assert.deepEqual(ok.negotiatedCaps, [
    "dataroom.share.read",
    "marketplace.catalog.read",
  ]);
  assert.equal(ok.slaMet, true);
  assert.equal(ok.status, "ACTIVE");

  const slow = negotiateCapabilities(
    ["dataroom.share.read"],
    ["dataroom.share.read"],
    50,
  );
  assert.equal(slow.slaMet, false);
  assert.equal(slow.status, "DEGRADED");

  assert.throws(
    () => negotiateCapabilities(["cap.a"], ["cap.b"], 10),
    /no overlapping capabilities/i,
  );
});

test("crypto HMAC-SHA256 checksum verifies intact payload and detects tampering", () => {
  const payload = {
    teamId: "team_alpha",
    idempotencyKey: "idem-1001",
    partnerOrgDomain: "partner.example.com",
    negotiatedCaps: ["dataroom.share.read"],
    handshakeLatencyMs: 22,
    status: "ACTIVE" as const,
    version: 1,
    payloadJson: { tier: "enterprise", region: "us-east-1" },
    createdByUserId: "user_admin_1",
  };

  const checksum = computeFederationAuditChecksum(payload, TEST_SECRET);
  assert.equal(checksum.length, 64);
  assert.equal(
    verifyFederationAuditChecksum(payload, checksum, TEST_SECRET),
    true,
  );
  assert.equal(
    verifyFederationAuditChecksum(
      { ...payload, handshakeLatencyMs: 99 },
      checksum,
      TEST_SECRET,
    ),
    false,
  );

  const prev = {
    a: process.env.DOCUSEND_FEDERATED_SHARING_SECRET,
    b: process.env.DOCUSEND_SIGNING_SECRET,
    c: process.env.NEXTAUTH_SECRET,
  };
  delete process.env.DOCUSEND_FEDERATED_SHARING_SECRET;
  delete process.env.DOCUSEND_SIGNING_SECRET;
  delete process.env.NEXTAUTH_SECRET;
  try {
    assert.throws(
      () => computeFederationAuditChecksum(payload),
      (err: unknown) => err instanceof EnvConfigError,
    );
  } finally {
    if (prev.a !== undefined)
      process.env.DOCUSEND_FEDERATED_SHARING_SECRET = prev.a;
    if (prev.b !== undefined) process.env.DOCUSEND_SIGNING_SECRET = prev.b;
    if (prev.c !== undefined) process.env.NEXTAUTH_SECRET = prev.c;
  }
});

test("service enforces idempotency, tenant isolation, optimistic locking, circuit breaker, and rate limiting", async () => {
  const repo = new InMemoryFederationRepository();
  const events: string[] = [];
  const service = new FederatedSharingService({
    repository: repo,
    signingSecret: TEST_SECRET,
    emitEvent: (ev) => {
      events.push(ev.type);
    },
  });

  const created = await service.createLink(
    {
      teamId: "team_alpha",
      idempotencyKey: "idem-dup-1",
      partnerOrgDomain: "partner.example.com",
      partnerCaps: ["dataroom.share.read", "marketplace.catalog.read"],
      handshakeLatencyMs: 18,
    },
    "user_admin_1",
  );
  assert.equal(created.deduplicated, false);
  assert.equal(created.record.status, "ACTIVE");
  assert.equal(created.event?.specversion, "1.0");
  assert.equal(created.event?.type, EVENT_TYPE);

  const duplicate = await service.createLink(
    {
      teamId: "team_alpha",
      idempotencyKey: "idem-dup-1",
      partnerOrgDomain: "partner.example.com",
      partnerCaps: ["dataroom.share.read"],
    },
    "user_admin_1",
  );
  assert.equal(duplicate.deduplicated, true);
  assert.equal(duplicate.record.id, created.record.id);
  assert.equal(events.length, 1);

  await assert.rejects(
    () =>
      service.updateLink(
        {
          id: created.record.id,
          teamId: "team_beta",
          expectedVersion: 1,
          status: "SUSPENDED",
        },
        "user_admin_1",
      ),
    (err: { httpStatus?: number }) => err.httpStatus === 404,
  );

  await assert.rejects(
    () =>
      service.updateLink(
        {
          id: created.record.id,
          teamId: "team_alpha",
          expectedVersion: 99,
          status: "SUSPENDED",
        },
        "user_admin_1",
      ),
    (err: { httpStatus?: number }) => err.httpStatus === 409,
  );

  const rateService = new FederatedSharingService({
    repository: repo,
    rateLimiter: new TenantTokenBucketRateLimiter(1, 0.001),
    signingSecret: TEST_SECRET,
  });
  await rateService.listLinks({ teamId: "team_alpha" });
  await assert.rejects(
    () => rateService.listLinks({ teamId: "team_alpha" }),
    (err: { httpStatus?: number }) => err.httpStatus === 429,
  );

  const failingRepo: FederatedSharingRepository = {
    listByTeam: async () => {
      throw new Error("DB down");
    },
    findById: async () => null,
    findByIdempotencyKey: async () => null,
    create: async () => {
      throw new Error("DB down");
    },
    updateWithOptimisticLock: async () => null,
    delete: async () => false,
  };
  const cbService = new FederatedSharingService({
    repository: failingRepo,
    circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
    signingSecret: TEST_SECRET,
  });
  for (let i = 0; i < 5; i += 1) {
    await assert.rejects(() => cbService.listLinks({ teamId: "team_cb" }));
  }
  await assert.rejects(
    () => cbService.listLinks({ teamId: "team_cb" }),
    (err: { httpStatus?: number; code?: string }) =>
      err.httpStatus === 503 && err.code === "CIRCUIT_OPEN",
  );
});

test("route handlers return 200/201/400/401/403/409 with Cache-Control: no-store", async () => {
  const repo = new InMemoryFederationRepository();
  const service = new FederatedSharingService({
    repository: repo,
    signingSecret: TEST_SECRET,
  });
  const authDeps = makeAuthDeps();

  const badQueryRes = await handleGet(new Request(`${BASE_URL}`), {
    authDeps,
    service,
  });
  assert.equal(badQueryRes.status, 400);
  assert.equal(badQueryRes.headers.get("cache-control"), "no-store");

  const unauthRes = await handleGet(
    new Request(`${BASE_URL}?teamId=team_alpha`),
    {
      authDeps: makeAuthDeps({ getSessionUserId: async () => null }),
      service,
    },
  );
  assert.equal(unauthRes.status, 401);
  assert.equal(unauthRes.headers.get("cache-control"), "no-store");

  const spoofRes = await handleGet(
    new Request(`${BASE_URL}?teamId=team_alpha`, {
      headers: { "x-tenant-id": "team_alpha" },
    }),
    { authDeps, service },
  );
  assert.equal(spoofRes.status, 403);
  assert.equal(spoofRes.headers.get("cache-control"), "no-store");

  const memberPostRes = await handlePost(
    new Request(BASE_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        teamId: "team_alpha",
        idempotencyKey: "idem-member-1",
        partnerOrgDomain: "partner.example.com",
        partnerCaps: ["dataroom.share.read"],
      }),
    }),
    {
      authDeps: makeAuthDeps({
        findUserTeamMembership: async () => ({
          role: "MEMBER",
          status: "ACTIVE",
          blockedAt: null,
        }),
      }),
      service,
    },
  );
  assert.equal(memberPostRes.status, 403);
  assert.equal(memberPostRes.headers.get("cache-control"), "no-store");

  const createRes = await handlePost(
    new Request(BASE_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        teamId: "team_alpha",
        idempotencyKey: "idem-route-1",
        partnerOrgDomain: "partner.example.com",
        partnerCaps: ["dataroom.share.read", "audit.stream.v1"],
        handshakeLatencyMs: 25,
      }),
    }),
    { authDeps, service },
  );
  assert.equal(createRes.status, 201);
  assert.equal(createRes.headers.get("cache-control"), "no-store");
  const createJson = (await createRes.json()) as {
    featureId: string;
    data: FederationLinkRecord;
    event: { type: string };
  };
  assert.equal(createJson.featureId, FEATURE_ID);
  assert.equal(createJson.event.type, EVENT_TYPE);

  const listRes = await handleGet(
    new Request(`${BASE_URL}?teamId=team_alpha`),
    { authDeps, service },
  );
  assert.equal(listRes.status, 200);
  assert.equal(listRes.headers.get("cache-control"), "no-store");
  const listJson = (await listRes.json()) as {
    data: FederationLinkRecord[];
  };
  assert.equal(listJson.data.length, 1);

  const conflictRes = await handlePatch(
    new Request(BASE_URL, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: createJson.data.id,
        teamId: "team_alpha",
        expectedVersion: 5,
        status: "SUSPENDED",
      }),
    }),
    { authDeps, service },
  );
  assert.equal(conflictRes.status, 409);
  assert.equal(conflictRes.headers.get("cache-control"), "no-store");

  const updateRes = await handlePatch(
    new Request(BASE_URL, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: createJson.data.id,
        teamId: "team_alpha",
        expectedVersion: 1,
        status: "SUSPENDED",
      }),
    }),
    { authDeps, service },
  );
  assert.equal(updateRes.status, 200);
  assert.equal(updateRes.headers.get("cache-control"), "no-store");

  const deleteRes = await handleDelete(
    new Request(
      `${BASE_URL}?id=${encodeURIComponent(createJson.data.id)}&teamId=team_alpha`,
      { method: "DELETE" },
    ),
    { authDeps, service },
  );
  assert.equal(deleteRes.status, 200);
  assert.equal(deleteRes.headers.get("cache-control"), "no-store");
});
