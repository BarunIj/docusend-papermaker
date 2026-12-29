import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  handleDelete,
  handleGet,
  handlePatch,
  handlePost,
} from "@/app/api/v2/docusend_papermaker/investor-persona-matcher/handlers";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  computeAuditChecksum,
  getInvestorPersonaSigningSecret,
  verifyAuditChecksum,
} from "@/lib/investor-persona-matcher/crypto";
import type {
  InvestorPersonaMatcherRepository,
  RepositoryCreateRecordData,
  RepositoryListFilter,
  RepositoryUpdateRecordData,
} from "@/lib/investor-persona-matcher/repository";
import {
  clusterInvestorPersona,
  InvestorPersonaMatcherService,
  InvestorPersonaServiceError,
} from "@/lib/investor-persona-matcher/service";
import {
  INVESTOR_PERSONA_MATCHER_EVENT_TYPE,
  type InvestorPersonaMatchRecord,
} from "@/lib/investor-persona-matcher/types";

const TEST_SIGNING_SECRET = "test-signing-secret-r35-f47-at-least-32-chars";

class InMemoryInvestorPersonaRepository implements InvestorPersonaMatcherRepository {
  public rows = new Map<string, InvestorPersonaMatchRecord>();
  public seq = 0;

  async findById(
    teamId: string,
    id: string,
  ): Promise<InvestorPersonaMatchRecord | null> {
    const row = this.rows.get(id);
    if (!row || row.teamId !== teamId) return null;
    return structuredClone(row);
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<InvestorPersonaMatchRecord | null> {
    for (const row of this.rows.values()) {
      if (row.teamId === teamId && row.idempotencyKey === idempotencyKey) {
        return structuredClone(row);
      }
    }
    return null;
  }

  async listByTeam(
    filter: RepositoryListFilter,
  ): Promise<InvestorPersonaMatchRecord[]> {
    const matched = Array.from(this.rows.values()).filter((row) => {
      if (row.teamId !== filter.teamId) return false;
      if (filter.inviteDomain && row.inviteDomain !== filter.inviteDomain) {
        return false;
      }
      if (filter.status && row.status !== filter.status) return false;
      return true;
    });
    return matched.slice(0, filter.limit).map((r) => structuredClone(r));
  }

  async create(
    data: RepositoryCreateRecordData,
  ): Promise<InvestorPersonaMatchRecord> {
    this.seq += 1;
    const now = new Date();
    const record: InvestorPersonaMatchRecord = {
      id: `match_${this.seq}`,
      teamId: data.teamId,
      idempotencyKey: data.idempotencyKey,
      inviteDomain: data.inviteDomain,
      inferredPersona: data.inferredPersona,
      thesisScore: data.thesisScore,
      gdprOptOut: data.gdprOptOut,
      status: data.status,
      version: data.version,
      auditChecksum: data.auditChecksum,
      payloadJson: structuredClone(data.payloadJson),
      createdByUserId: data.createdByUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.rows.set(record.id, record);
    return structuredClone(record);
  }

  async updateWithVersion(params: {
    teamId: string;
    id: string;
    expectedVersion: number;
    data: RepositoryUpdateRecordData;
  }): Promise<InvestorPersonaMatchRecord | null> {
    const existing = this.rows.get(params.id);
    if (
      !existing ||
      existing.teamId !== params.teamId ||
      existing.version !== params.expectedVersion
    ) {
      return null;
    }
    const updated: InvestorPersonaMatchRecord = {
      ...existing,
      inferredPersona: params.data.inferredPersona,
      thesisScore: params.data.thesisScore,
      gdprOptOut: params.data.gdprOptOut,
      status: params.data.status,
      version: params.data.version,
      auditChecksum: params.data.auditChecksum,
      payloadJson: structuredClone(params.data.payloadJson),
      updatedAt: new Date(),
    };
    this.rows.set(existing.id, updated);
    return structuredClone(updated);
  }

  async deleteById(teamId: string, id: string): Promise<boolean> {
    const existing = this.rows.get(id);
    if (!existing || existing.teamId !== teamId) return false;
    this.rows.delete(id);
    return true;
  }
}

function makeAuthDeps(overrides?: {
  userId?: string | null;
  role?: string;
  teamId?: string;
}): AuthDependencies {
  const userId = overrides?.userId === undefined ? "user_1" : overrides.userId;
  const role = overrides?.role ?? "ADMIN";
  const allowedTeamId = overrides?.teamId ?? "team_alpha";
  return {
    async getSessionUserId() {
      return userId;
    },
    async findRestrictedToken() {
      return null;
    },
    async findUserTeamMembership(uid, tid) {
      if (!uid || tid !== allowedTeamId) return null;
      return {
        role,
        status: "ACTIVE",
        blockedAt: null,
      };
    },
  };
}

describe("R35-F47 Investor/Acquirer Persona & Thesis Matcher", () => {
  it("clusters strategic acquirer behavioral signals and enforces GDPR opt-out", () => {
    const matched = clusterInvestorPersona({
      inviteDomain: "corpdev-buyer.com",
      gdprOptOut: false,
      behavioralSignals: {
        pageViews: 10,
        dwellSeconds: 900,
        sectionsViewed: ["synergies", "ip", "integration"],
        downloads: 2,
        submittedQuestions: true,
        thesisKeywords: ["acquisition"],
      },
    });

    assert.equal(matched.inferredPersona, "STRATEGIC_ACQUIRER");
    assert.equal(matched.status, "MATCHED");
    assert.equal(matched.trackingEnabled, true);
    assert.ok(matched.thesisScore > 50);

    const optedOut = clusterInvestorPersona({
      inviteDomain: "eu-fund.eu",
      gdprOptOut: true,
      behavioralSignals: {
        pageViews: 20,
        dwellSeconds: 1200,
        sectionsViewed: ["synergies", "ebitda"],
        downloads: 5,
        submittedQuestions: true,
        thesisKeywords: ["buyout"],
      },
    });

    assert.equal(optedOut.inferredPersona, "OPTED_OUT");
    assert.equal(optedOut.status, "GDPR_OPTED_OUT");
    assert.equal(optedOut.thesisScore, 0);
    assert.equal(optedOut.trackingEnabled, false);
    assert.equal(optedOut.sanitizedSignals, null);
    assert.deepEqual(optedOut.matchedKeywords, []);
  });

  it("computes and verifies HMAC-SHA256 audit checksums and fails closed without env secret", () => {
    const payload = {
      teamId: "team_alpha",
      idempotencyKey: "idem-1",
      inviteDomain: "acme.vc",
      inferredPersona: "VENTURE_CAPITAL",
      thesisScore: 72.5,
      gdprOptOut: false,
      status: "MATCHED",
      version: 1,
      payloadJson: { trackingEnabled: true },
    };

    const hex = computeAuditChecksum(payload, TEST_SIGNING_SECRET);
    assert.equal(hex.length, 64);
    assert.equal(verifyAuditChecksum(payload, hex, TEST_SIGNING_SECRET), true);
    assert.equal(
      verifyAuditChecksum(
        { ...payload, thesisScore: 73.5 },
        hex,
        TEST_SIGNING_SECRET,
      ),
      false,
    );

    const prev = {
      INVESTOR_PERSONA_MATCHER_SIGNING_SECRET:
        process.env.INVESTOR_PERSONA_MATCHER_SIGNING_SECRET,
      DOCUSEND_PAPERMAKER_SIGNING_SECRET:
        process.env.DOCUSEND_PAPERMAKER_SIGNING_SECRET,
      DOCUSEND_SIGNING_SECRET: process.env.DOCUSEND_SIGNING_SECRET,
      NEXTAUTH_SECRET: process.env.NEXTAUTH_SECRET,
    };
    delete process.env.INVESTOR_PERSONA_MATCHER_SIGNING_SECRET;
    delete process.env.DOCUSEND_PAPERMAKER_SIGNING_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;
    try {
      assert.throws(() => getInvestorPersonaSigningSecret());
    } finally {
      Object.assign(process.env, prev);
    }
  });

  it("enforces idempotency, optimistic locking (409), tenant isolation, rate limit (429), and circuit breaker", async () => {
    const repo = new InMemoryInvestorPersonaRepository();
    let nowMs = 1_000_000;
    const service = new InvestorPersonaMatcherService({
      repository: repo,
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
      rateLimiter: new TenantTokenBucketRateLimiter(10, 0),
      signingSecret: TEST_SIGNING_SECRET,
      now: () => nowMs,
    });

    const first = await service.createMatch(
      {
        teamId: "team_alpha",
        idempotencyKey: "k-1",
        inviteDomain: "growth-equity.com",
        behavioralSignals: { thesisKeywords: ["arr", "nrr", "saas"] },
      },
      "user_1",
    );
    assert.equal(first.idempotentReplay, false);
    assert.equal(first.event.specversion, "1.0");
    assert.equal(first.event.type, INVESTOR_PERSONA_MATCHER_EVENT_TYPE);

    const replay = await service.createMatch(
      {
        teamId: "team_alpha",
        idempotencyKey: "k-1",
        inviteDomain: "growth-equity.com",
      },
      "user_1",
    );
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.record.id, first.record.id);

    // Tenant isolation
    await assert.rejects(
      () => service.getMatchById("team_beta", first.record.id),
      (err: unknown) =>
        err instanceof InvestorPersonaServiceError && err.httpStatus === 404,
    );

    // Optimistic locking conflict
    await assert.rejects(
      () =>
        service.updateMatch({
          teamId: "team_alpha",
          id: first.record.id,
          expectedVersion: 99,
          status: "SEEDED",
        }),
      (err: unknown) =>
        err instanceof InvestorPersonaServiceError && err.httpStatus === 409,
    );

    // GDPR opt-out via update zeros behavioral tracking
    const optedOut = await service.updateMatch({
      teamId: "team_alpha",
      id: first.record.id,
      expectedVersion: 1,
      gdprOptOut: true,
      gdprOptOutReason: "EU data subject request",
    });
    assert.equal(optedOut.record.status, "GDPR_OPTED_OUT");
    assert.equal(optedOut.record.thesisScore, 0);
    assert.equal(optedOut.record.version, 2);
    assert.equal(optedOut.record.payloadJson.behavioralSignals, null);
    assert.equal(optedOut.record.payloadJson.trackingEnabled, false);

    // Exhaust rate limit (429)
    const tightLimiterService = new InvestorPersonaMatcherService({
      repository: repo,
      rateLimiter: new TenantTokenBucketRateLimiter(1, 0),
      signingSecret: TEST_SIGNING_SECRET,
      now: () => nowMs,
    });
    await tightLimiterService.listMatches({ teamId: "team_alpha" });
    await assert.rejects(
      () => tightLimiterService.listMatches({ teamId: "team_alpha" }),
      (err: unknown) =>
        err instanceof InvestorPersonaServiceError && err.httpStatus === 429,
    );

    // Circuit breaker opens after 5 failures within 30s
    const failingRepo: InvestorPersonaMatcherRepository = {
      ...repo,
      async findByIdempotencyKey() {
        throw new Error("DB down");
      },
      async listByTeam() {
        throw new Error("DB down");
      },
    };
    const cbService = new InvestorPersonaMatcherService({
      repository: failingRepo,
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
      rateLimiter: new TenantTokenBucketRateLimiter(100, 1),
      signingSecret: TEST_SIGNING_SECRET,
      now: () => nowMs,
    });
    for (let i = 0; i < 5; i += 1) {
      nowMs += 1000;
      await assert.rejects(() =>
        cbService.listMatches({ teamId: "team_alpha" }),
      );
    }
    const degradedList = await cbService.listMatches({ teamId: "team_alpha" });
    assert.equal(degradedList.degraded, true);
    assert.deepEqual(degradedList.records, []);
  });

  it("handles route handlers 200/201/400/401/403/409 with Cache-Control: no-store", async () => {
    const repo = new InMemoryInvestorPersonaRepository();
    const service = new InvestorPersonaMatcherService({
      repository: repo,
      signingSecret: TEST_SIGNING_SECRET,
    });
    const baseUrl =
      "http://localhost/api/v2/docusend_papermaker/investor-persona-matcher";

    // 400 validation error
    const badReq = new Request(baseUrl, { method: "GET" });
    const badRes = await handleGet(badReq, {
      service,
      authDeps: makeAuthDeps(),
    });
    assert.equal(badRes.status, 400);
    assert.equal(badRes.headers.get("cache-control"), "no-store");

    // 401 unauthenticated
    const unauthReq = new Request(`${baseUrl}?teamId=team_alpha`, {
      method: "GET",
    });
    const unauthRes = await handleGet(unauthReq, {
      service,
      authDeps: makeAuthDeps({ userId: null }),
    });
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    // 403 spoofable header rejected
    const spoofReq = new Request(`${baseUrl}?teamId=team_alpha`, {
      method: "GET",
      headers: { "x-tenant-id": "team_alpha" },
    });
    const spoofRes = await handleGet(spoofReq, {
      service,
      authDeps: makeAuthDeps(),
    });
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofRes.headers.get("cache-control"), "no-store");

    // 201 create
    const createReq = new Request(baseUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        teamId: "team_alpha",
        idempotencyKey: "route-idem-1",
        inviteDomain: "sequoia-example.vc",
        behavioralSignals: { thesisKeywords: ["seed", "tam", "moat"] },
      }),
    });
    const createRes = await handlePost(createReq, {
      service,
      authDeps: makeAuthDeps(),
    });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("cache-control"), "no-store");
    const createdBody = (await createRes.json()) as {
      record: InvestorPersonaMatchRecord;
    };

    // 200 list
    const listReq = new Request(`${baseUrl}?teamId=team_alpha`, {
      method: "GET",
    });
    const listRes = await handleGet(listReq, {
      service,
      authDeps: makeAuthDeps(),
    });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("cache-control"), "no-store");

    // 409 version conflict on patch
    const conflictReq = new Request(baseUrl, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        teamId: "team_alpha",
        id: createdBody.record.id,
        expectedVersion: 5,
        status: "SEEDED",
      }),
    });
    const conflictRes = await handlePatch(conflictReq, {
      service,
      authDeps: makeAuthDeps(),
    });
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    // 200 patch
    const patchReq = new Request(baseUrl, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        teamId: "team_alpha",
        id: createdBody.record.id,
        expectedVersion: 1,
        status: "GDPR_OPTED_OUT",
        gdprOptOut: true,
      }),
    });
    const patchRes = await handlePatch(patchReq, {
      service,
      authDeps: makeAuthDeps(),
    });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.headers.get("cache-control"), "no-store");

    // 200 delete
    const delReq = new Request(
      `${baseUrl}?teamId=team_alpha&id=${encodeURIComponent(createdBody.record.id)}`,
      { method: "DELETE" },
    );
    const delRes = await handleDelete(delReq, {
      service,
      authDeps: makeAuthDeps({ role: "ADMIN" }),
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.headers.get("cache-control"), "no-store");
  });
});
