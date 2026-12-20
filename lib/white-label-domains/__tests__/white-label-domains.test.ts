import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import { createWhiteLabelDomainRouteHandlers } from "@/app/api/v2/docusend_papermaker/white-label-domains/handlers";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  generateDnsVerificationToken,
  PrismaWhiteLabelDomainRepository,
  verifyDomainAuditChecksum,
  WHITE_LABEL_DOMAIN_CLOUD_EVENT_TYPE,
  WhiteLabelDomainService,
  type PrismaWhiteLabelDomainClient,
} from "@/lib/white-label-domains";

interface StoredDomain {
  id: string;
  teamId: string;
  idempotencyKey: string;
  hostname: string;
  verificationToken: string;
  dnsVerified: boolean;
  tlsStatus: string;
  isolateMemoryMb: number;
  isolateCpuMs: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

interface StoredCert {
  id: string;
  domainId: string;
  teamId: string;
  fingerprintSha256: string;
  issuer: string;
  expiresAt: Date;
  createdAt: Date;
}

function createMockPrismaClient(options?: { failNextReads?: boolean }) {
  const domains = new Map<string, StoredDomain>();
  const certs = new Map<string, StoredCert>();
  let seq = 0;
  let shouldFail = Boolean(options?.failNextReads);

  const attachCerts = (row: StoredDomain) => ({
    ...row,
    certificates: Array.from(certs.values())
      .filter((c) => c.domainId === row.id && c.teamId === row.teamId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
  });

  const matchesWhere = (
    row: Record<string, unknown>,
    where: Record<string, unknown>,
  ): boolean => {
    for (const [k, v] of Object.entries(where)) {
      if (v !== undefined && row[k] !== v) return false;
    }
    return true;
  };

  const client: PrismaWhiteLabelDomainClient = {
    whiteLabelDomain: {
      async findFirst({ where }) {
        if (shouldFail) throw new Error("Simulated database connection error");
        for (const row of domains.values()) {
          if (matchesWhere(row as unknown as Record<string, unknown>, where)) {
            return attachCerts(row);
          }
        }
        return null;
      },
      async findMany({ where }) {
        if (shouldFail) throw new Error("Simulated database connection error");
        return Array.from(domains.values())
          .filter((row) =>
            matchesWhere(row as unknown as Record<string, unknown>, where),
          )
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .map(attachCerts);
      },
      async create({ data }) {
        if (shouldFail) throw new Error("Simulated database connection error");
        for (const existing of domains.values()) {
          if (
            existing.teamId === data.teamId &&
            (existing.hostname === data.hostname ||
              existing.idempotencyKey === data.idempotencyKey)
          ) {
            const err = new Error("Unique constraint failed") as Error & {
              code?: string;
            };
            err.code = "P2002";
            throw err;
          }
        }
        seq += 1;
        const now = new Date();
        const row: StoredDomain = {
          id: `dom_${seq}`,
          teamId: String(data.teamId),
          idempotencyKey: String(data.idempotencyKey),
          hostname: String(data.hostname),
          verificationToken: String(data.verificationToken),
          dnsVerified: Boolean(data.dnsVerified),
          tlsStatus: String(data.tlsStatus),
          isolateMemoryMb: Number(data.isolateMemoryMb),
          isolateCpuMs: Number(data.isolateCpuMs),
          status: String(data.status),
          version: Number(data.version),
          auditChecksum: String(data.auditChecksum),
          payloadJson: data.payloadJson ?? {},
          createdByUserId: String(data.createdByUserId),
          createdAt: now,
          updatedAt: now,
        };
        domains.set(row.id, row);
        return attachCerts(row);
      },
      async updateMany({ where, data }) {
        if (shouldFail) throw new Error("Simulated database connection error");
        let count = 0;
        for (const [id, row] of domains.entries()) {
          if (matchesWhere(row as unknown as Record<string, unknown>, where)) {
            domains.set(id, {
              ...row,
              ...(data as Partial<StoredDomain>),
              updatedAt: new Date(),
            });
            count += 1;
          }
        }
        return { count };
      },
      async deleteMany({ where }) {
        if (shouldFail) throw new Error("Simulated database connection error");
        let count = 0;
        for (const [id, row] of domains.entries()) {
          if (matchesWhere(row as unknown as Record<string, unknown>, where)) {
            domains.delete(id);
            count += 1;
          }
        }
        return { count };
      },
    },
    whiteLabelDomainCert: {
      async create({ data }) {
        if (shouldFail) throw new Error("Simulated database connection error");
        seq += 1;
        const row: StoredCert = {
          id: `cert_${seq}`,
          domainId: String(data.domainId),
          teamId: String(data.teamId),
          fingerprintSha256: String(data.fingerprintSha256),
          issuer: String(data.issuer),
          expiresAt:
            data.expiresAt instanceof Date
              ? data.expiresAt
              : new Date(String(data.expiresAt)),
          createdAt: new Date(),
        };
        certs.set(row.id, row);
        return row;
      },
      async findMany({ where }) {
        if (shouldFail) throw new Error("Simulated database connection error");
        return Array.from(certs.values())
          .filter((row) =>
            matchesWhere(row as unknown as Record<string, unknown>, where),
          )
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      },
      async deleteMany({ where }) {
        if (shouldFail) throw new Error("Simulated database connection error");
        let count = 0;
        for (const [id, row] of certs.entries()) {
          if (matchesWhere(row as unknown as Record<string, unknown>, where)) {
            certs.delete(id);
            count += 1;
          }
        }
        return { count };
      },
    },
    async $transaction(fn) {
      return fn(client);
    },
  };

  return {
    client,
    domains,
    certs,
    setFail(next: boolean) {
      shouldFail = next;
    },
  };
}

function createAuthDeps(overrides?: {
  userId?: string | null;
  role?: string;
  teamId?: string;
  status?: string;
  blockedAt?: Date | null;
  tokenTeamId?: string;
}): Partial<AuthDependencies> {
  const activeUserId =
    overrides?.userId !== undefined ? overrides.userId : "user_admin_1";
  const activeTeamId = overrides?.teamId ?? "team_alpha";
  const activeRole = overrides?.role ?? "ADMIN";
  const activeStatus = overrides?.status ?? "ACTIVE";
  const blockedAt = overrides?.blockedAt ?? null;

  return {
    async getSessionUserId() {
      return activeUserId;
    },
    async findRestrictedToken(hashedToken: string) {
      if (hashedToken === "invalid") return null;
      if (overrides?.tokenTeamId) {
        return {
          teamId: overrides.tokenTeamId,
          userId: activeUserId ?? "user_token_1",
          subjectType: "user",
          mode: "live",
          expires: null,
        };
      }
      return null;
    },
    async findUserTeamMembership(userId: string, teamId: string) {
      if (!userId || teamId !== activeTeamId) return null;
      return {
        role: activeRole,
        status: activeStatus,
        blockedAt,
      };
    },
  };
}

const API_URL =
  "https://app.docusend.test/api/v2/docusend_papermaker/white-label-domains";

describe("R35-F08 Custom White-Label Deal-Room Domains", () => {
  const originalEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    originalEnv.DOCUSEND_DOMAIN_SIGNING_SECRET =
      process.env.DOCUSEND_DOMAIN_SIGNING_SECRET;
    originalEnv.DOCUSEND_SIGNING_SECRET = process.env.DOCUSEND_SIGNING_SECRET;
    originalEnv.NEXTAUTH_SECRET = process.env.NEXTAUTH_SECRET;
    process.env.DOCUSEND_DOMAIN_SIGNING_SECRET =
      "test-f08-domain-signing-secret-32chars!";
  });

  afterEach(() => {
    for (const key of [
      "DOCUSEND_DOMAIN_SIGNING_SECRET",
      "DOCUSEND_SIGNING_SECRET",
      "NEXTAUTH_SECRET",
    ]) {
      const prev = originalEnv[key];
      if (prev === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = prev;
      }
    }
  });

  it("executes full CRUD, HMAC DNS verification, TLS cert provisioning, CloudEvents 1.0, and SSE via PrismaWhiteLabelDomainRepository", async () => {
    const mockDb = createMockPrismaClient();
    const repo = new PrismaWhiteLabelDomainRepository(mockDb.client);
    const service = new WhiteLabelDomainService({ repository: repo });
    const handlers = createWhiteLabelDomainRouteHandlers({
      service,
      authDeps: createAuthDeps(),
    });

    // 1. POST create domain
    const createRes = await handlers.POST(
      new Request(API_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": "idem-create-acme-001",
        },
        body: JSON.stringify({
          teamId: "team_alpha",
          hostname: "Deals.Acme-Capital.COM",
          isolateMemoryMb: 256,
          isolateCpuMs: 100,
          payloadJson: { brandTitle: "Acme Investor Room" },
        }),
      }),
    );
    assert.equal(createRes.status, 201);
    const createdBody = (await createRes.json()) as {
      domain: {
        id: string;
        hostname: string;
        verificationToken: string;
        dnsVerified: boolean;
        tlsStatus: string;
        status: string;
        version: number;
        auditChecksum: string;
        isolateMemoryMb: number;
        isolateCpuMs: number;
        payloadJson: Record<string, unknown>;
      };
      idempotentReplay: boolean;
      cloudEvent: {
        specversion: string;
        type: string;
        source: string;
        subject: string;
        datacontenttype: string;
      };
    };

    assert.equal(createdBody.idempotentReplay, false);
    assert.equal(createdBody.domain.hostname, "deals.acme-capital.com");
    assert.equal(createdBody.domain.status, "PENDING_DNS");
    assert.equal(createdBody.domain.dnsVerified, false);
    assert.equal(createdBody.domain.version, 1);
    assert.ok(
      createdBody.domain.verificationToken.startsWith("docusend-verify="),
    );
    assert.equal(createdBody.cloudEvent.specversion, "1.0");
    assert.equal(
      createdBody.cloudEvent.type,
      WHITE_LABEL_DOMAIN_CLOUD_EVENT_TYPE,
    );
    assert.equal(
      verifyDomainAuditChecksum(
        {
          teamId: "team_alpha",
          hostname: createdBody.domain.hostname,
          verificationToken: createdBody.domain.verificationToken,
          dnsVerified: false,
          tlsStatus: createdBody.domain.tlsStatus,
          isolateMemoryMb: 256,
          isolateCpuMs: 100,
          status: "PENDING_DNS",
          version: 1,
          payloadJson: createdBody.domain.payloadJson,
        },
        createdBody.domain.auditChecksum,
      ),
      true,
    );

    // 2. Idempotent replay returns 200 with same domain ID
    const replayRes = await handlers.POST(
      new Request(API_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": "idem-create-acme-001",
        },
        body: JSON.stringify({
          teamId: "team_alpha",
          hostname: "deals.acme-capital.com",
        }),
      }),
    );
    assert.equal(replayRes.status, 200);
    const replayBody = (await replayRes.json()) as {
      domain: { id: string };
      idempotentReplay: boolean;
    };
    assert.equal(replayBody.idempotentReplay, true);
    assert.equal(replayBody.domain.id, createdBody.domain.id);

    // 3. GET list with SSE streaming
    const sseRes = await handlers.GET(
      new Request(`${API_URL}?teamId=team_alpha`, {
        method: "GET",
        headers: { accept: "text/event-stream" },
      }),
    );
    assert.equal(sseRes.status, 200);
    assert.match(
      sseRes.headers.get("content-type") ?? "",
      /^text\/event-stream/i,
    );
    const sseText = await sseRes.text();
    assert.ok(sseText.includes("event: progress"));
    assert.ok(sseText.includes("event: complete"));
    assert.ok(sseText.includes(WHITE_LABEL_DOMAIN_CLOUD_EVENT_TYPE));

    // 4. PATCH VERIFY_DNS with wrong token -> 400
    const badDnsRes = await handlers.PATCH(
      new Request(API_URL, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          id: createdBody.domain.id,
          version: 1,
          action: "VERIFY_DNS",
          dnsTxtValue: "docusend-verify=forged.0000000000",
        }),
      }),
    );
    assert.equal(badDnsRes.status, 400);

    // 5. PATCH VERIFY_DNS with valid HMAC token -> 200
    const verifyRes = await handlers.PATCH(
      new Request(API_URL, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          id: createdBody.domain.id,
          version: 1,
          action: "VERIFY_DNS",
          dnsTxtValue: createdBody.domain.verificationToken,
        }),
      }),
    );
    assert.equal(verifyRes.status, 200);
    const verifiedBody = (await verifyRes.json()) as {
      domain: { dnsVerified: boolean; status: string; version: number };
    };
    assert.equal(verifiedBody.domain.dnsVerified, true);
    assert.equal(verifiedBody.domain.status, "DNS_VERIFIED");
    assert.equal(verifiedBody.domain.version, 2);

    // 6. PATCH PROVISION_TLS -> 200 and certificate attached
    const tlsRes = await handlers.PATCH(
      new Request(API_URL, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          id: createdBody.domain.id,
          version: 2,
          action: "PROVISION_TLS",
        }),
      }),
    );
    assert.equal(tlsRes.status, 200);
    const tlsBody = (await tlsRes.json()) as {
      domain: {
        tlsStatus: string;
        status: string;
        version: number;
        certificates: Array<{ id: string; fingerprintSha256: string }>;
      };
    };
    assert.equal(tlsBody.domain.tlsStatus, "ACTIVE");
    assert.equal(tlsBody.domain.status, "ACTIVE");
    assert.equal(tlsBody.domain.version, 3);
    assert.equal(tlsBody.domain.certificates.length, 1);

    // 7. DELETE cascade + non-resurrection verification
    const delRes = await handlers.DELETE(
      new Request(
        `${API_URL}?teamId=team_alpha&id=${createdBody.domain.id}&version=3`,
        { method: "DELETE" },
      ),
    );
    assert.equal(delRes.status, 200);

    const remainingCerts = await repo.listCertificates(
      "team_alpha",
      createdBody.domain.id,
    );
    assert.equal(remainingCerts.length, 0);

    const listAfterDelete = await handlers.GET(
      new Request(`${API_URL}?teamId=team_alpha`, { method: "GET" }),
    );
    const listJson = (await listAfterDelete.json()) as { domains: unknown[] };
    assert.equal(listJson.domains.length, 0);

    // Non-resurrection: PATCH against deleted domain ID must return 404
    const patchDeleted = await handlers.PATCH(
      new Request(API_URL, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          id: createdBody.domain.id,
          version: 3,
          action: "UPDATE_CONFIG",
          isolateMemoryMb: 128,
        }),
      }),
    );
    assert.equal(patchDeleted.status, 404);
  });

  it("rejects invalid hostnames (localhost, IPs, wildcards) and out-of-range isolate quotas with 400", async () => {
    const mockDb = createMockPrismaClient();
    const handlers = createWhiteLabelDomainRouteHandlers({
      service: new WhiteLabelDomainService({
        repository: new PrismaWhiteLabelDomainRepository(mockDb.client),
      }),
      authDeps: createAuthDeps(),
    });

    const invalidHosts = [
      "localhost",
      "sub.localhost",
      "127.0.0.1",
      "::1",
      "*.acme.com",
      "not-an-fqdn",
      "https://deals.acme.com",
    ];

    for (const badHost of invalidHosts) {
      const res = await handlers.POST(
        new Request(API_URL, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_alpha",
            hostname: badHost,
          }),
        }),
      );
      assert.equal(
        res.status,
        400,
        `Expected 400 for invalid hostname: ${badHost}`,
      );
    }

    const badQuotaRes = await handlers.POST(
      new Request(API_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          hostname: "valid.acme.com",
          isolateMemoryMb: 2048,
          isolateCpuMs: 5,
        }),
      }),
    );
    assert.equal(badQuotaRes.status, 400);
  });

  it("enforces fail-closed 401 and 403 authentication and RBAC checks", async () => {
    const mockDb = createMockPrismaClient();
    const repo = new PrismaWhiteLabelDomainRepository(mockDb.client);

    // 401 unauthenticated
    const unauthHandlers = createWhiteLabelDomainRouteHandlers({
      service: new WhiteLabelDomainService({ repository: repo }),
      authDeps: createAuthDeps({ userId: null }),
    });
    const res401 = await unauthHandlers.GET(
      new Request(`${API_URL}?teamId=team_alpha`, { method: "GET" }),
    );
    assert.equal(res401.status, 401);

    // 403 spoofed identity header
    const adminHandlers = createWhiteLabelDomainRouteHandlers({
      service: new WhiteLabelDomainService({ repository: repo }),
      authDeps: createAuthDeps({ role: "ADMIN" }),
    });
    const resSpoof = await adminHandlers.GET(
      new Request(`${API_URL}?teamId=team_alpha`, {
        method: "GET",
        headers: { "x-tenant-id": "team_other" },
      }),
    );
    assert.equal(resSpoof.status, 403);

    // 403 MEMBER cannot mutate (POST)
    const memberHandlers = createWhiteLabelDomainRouteHandlers({
      service: new WhiteLabelDomainService({ repository: repo }),
      authDeps: createAuthDeps({ role: "MEMBER" }),
    });
    const resMemberPost = await memberHandlers.POST(
      new Request(API_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          hostname: "deals.member-test.com",
        }),
      }),
    );
    assert.equal(resMemberPost.status, 403);

    // 403 cross-tenant bearer token
    const crossTenantHandlers = createWhiteLabelDomainRouteHandlers({
      service: new WhiteLabelDomainService({ repository: repo }),
      authDeps: createAuthDeps({ tokenTeamId: "team_beta" }),
    });
    const resCrossTenant = await crossTenantHandlers.GET(
      new Request(`${API_URL}?teamId=team_alpha`, {
        method: "GET",
        headers: { authorization: "Bearer valid_token_for_beta" },
      }),
    );
    assert.equal(resCrossTenant.status, 403);
  });

  it("returns 409 on optimistic locking version conflict and duplicate hostname", async () => {
    const mockDb = createMockPrismaClient();
    const handlers = createWhiteLabelDomainRouteHandlers({
      service: new WhiteLabelDomainService({
        repository: new PrismaWhiteLabelDomainRepository(mockDb.client),
      }),
      authDeps: createAuthDeps(),
    });

    const createRes = await handlers.POST(
      new Request(API_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          hostname: "portal.conflict-test.com",
          idempotencyKey: "idem-conflict-001",
        }),
      }),
    );
    assert.equal(createRes.status, 201);
    const { domain } = (await createRes.json()) as {
      domain: { id: string; version: number };
    };

    // Duplicate hostname with different idempotencyKey -> 409
    const dupHostRes = await handlers.POST(
      new Request(API_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          hostname: "portal.conflict-test.com",
          idempotencyKey: "idem-conflict-002",
        }),
      }),
    );
    assert.equal(dupHostRes.status, 409);

    // Stale version on PATCH -> 409
    const stalePatchRes = await handlers.PATCH(
      new Request(API_URL, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          id: domain.id,
          version: 99,
          action: "UPDATE_CONFIG",
          isolateMemoryMb: 256,
        }),
      }),
    );
    assert.equal(stalePatchRes.status, 409);
  });

  it("enforces per-tenant 429 token-bucket rate limiting and 503 circuit breaker isolation", async () => {
    const mockDb = createMockPrismaClient();
    const rateLimiter = new TenantTokenBucketRateLimiter(1, 0.01);
    const rateLimitedHandlers = createWhiteLabelDomainRouteHandlers({
      service: new WhiteLabelDomainService({
        repository: new PrismaWhiteLabelDomainRepository(mockDb.client),
        rateLimiter,
      }),
      authDeps: createAuthDeps(),
    });

    const first = await rateLimitedHandlers.GET(
      new Request(`${API_URL}?teamId=team_alpha`, { method: "GET" }),
    );
    assert.equal(first.status, 200);

    const second = await rateLimitedHandlers.GET(
      new Request(`${API_URL}?teamId=team_alpha`, { method: "GET" }),
    );
    assert.equal(second.status, 429);
    assert.ok(Number(second.headers.get("retry-after")) >= 1);

    // Circuit breaker trips to 503 after threshold failures
    const failingDb = createMockPrismaClient({ failNextReads: true });
    const breaker = new TenantSlidingWindowCircuitBreaker(2, 30_000, 15_000);
    const breakerHandlers = createWhiteLabelDomainRouteHandlers({
      service: new WhiteLabelDomainService({
        repository: new PrismaWhiteLabelDomainRepository(failingDb.client),
        circuitBreaker: breaker,
      }),
      authDeps: createAuthDeps(),
    });

    const fail1 = await breakerHandlers.GET(
      new Request(`${API_URL}?teamId=team_alpha`, { method: "GET" }),
    );
    assert.equal(fail1.status, 500);
    const fail2 = await breakerHandlers.GET(
      new Request(`${API_URL}?teamId=team_alpha`, { method: "GET" }),
    );
    assert.equal(fail2.status, 500);

    // Now open -> 503 even before hitting DB
    failingDb.setFail(false);
    const openRes = await breakerHandlers.GET(
      new Request(`${API_URL}?teamId=team_alpha`, { method: "GET" }),
    );
    assert.equal(openRes.status, 503);
  });

  it("fails closed with EnvConfigError / 500 when all signing secret env vars are missing", async () => {
    delete process.env.DOCUSEND_DOMAIN_SIGNING_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;

    assert.throws(
      () =>
        generateDnsVerificationToken({
          teamId: "team_alpha",
          hostname: "deals.nosecret.com",
        }),
      (err: unknown) => err instanceof EnvConfigError,
    );

    const mockDb = createMockPrismaClient();
    const handlers = createWhiteLabelDomainRouteHandlers({
      service: new WhiteLabelDomainService({
        repository: new PrismaWhiteLabelDomainRepository(mockDb.client),
      }),
      authDeps: createAuthDeps(),
    });

    const res = await handlers.POST(
      new Request(API_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          hostname: "deals.nosecret.com",
        }),
      }),
    );
    assert.equal(res.status, 500);
    const body = (await res.json()) as { error: { code: string } };
    assert.equal(body.error.code, "ENV_CONFIG_ERROR");
  });
});
