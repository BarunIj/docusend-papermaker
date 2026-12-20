import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  handleCreateOverlay,
  handleDeleteOverlay,
  handleGetOverlays,
  handleUpdateOverlay,
} from "@/app/api/v2/docusend_papermaker/vdr-translation-overlay/handlers";
import {
  computeOverlayAuditChecksum,
  renderGlossaryLockedOverlay,
  UNOFFICIAL_TRANSLATION_BANNER_TEXT,
  VDR_TRANSLATION_OVERLAY_EVENT_TYPE,
  VdrOverlayServiceError,
  VdrTranslationOverlayService,
  verifyOverlayAuditChecksum,
  type ListOverlaysFilter,
  type RepositoryCreateData,
  type RepositoryUpdateData,
  type VdrTranslationOverlayRecord,
  type VdrTranslationOverlayRepository,
} from "../index";

const TEST_SECRET = "test-signing-secret-r35-f64-32bytes-ok";

class InMemoryOverlayRepository implements VdrTranslationOverlayRepository {
  public readonly rows = new Map<string, VdrTranslationOverlayRecord>();
  private seq = 1;
  public shouldThrowOnList = false;

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<VdrTranslationOverlayRecord | null> {
    for (const row of this.rows.values()) {
      if (row.teamId === teamId && row.idempotencyKey === idempotencyKey) {
        return row;
      }
    }
    return null;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<VdrTranslationOverlayRecord | null> {
    const row = this.rows.get(id);
    if (!row || row.teamId !== teamId) return null;
    return row;
  }

  async list(
    filter: ListOverlaysFilter,
  ): Promise<VdrTranslationOverlayRecord[]> {
    if (this.shouldThrowOnList) {
      throw new Error("Simulated database outage");
    }
    return [...this.rows.values()]
      .filter((row) => {
        if (row.teamId !== filter.teamId) return false;
        if (filter.documentId && row.documentId !== filter.documentId)
          return false;
        if (filter.targetLocale && row.targetLocale !== filter.targetLocale)
          return false;
        if (filter.status && row.status !== filter.status) return false;
        return true;
      })
      .slice(0, filter.limit ?? 50);
  }

  async create(
    data: RepositoryCreateData,
  ): Promise<VdrTranslationOverlayRecord> {
    const now = new Date();
    const record: VdrTranslationOverlayRecord = {
      id: `ovr_${this.seq++}`,
      teamId: data.teamId,
      idempotencyKey: data.idempotencyKey,
      documentId: data.documentId,
      targetLocale: data.targetLocale,
      glossaryLockJson: data.glossaryLockJson,
      unofficialBanner: data.unofficialBanner,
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
    data: RepositoryUpdateData,
  ): Promise<VdrTranslationOverlayRecord | null> {
    const existing = this.rows.get(data.id);
    if (!existing || existing.teamId !== data.teamId) return null;
    if (existing.version !== data.expectedVersion) return null;
    const updated: VdrTranslationOverlayRecord = {
      ...existing,
      status: data.status,
      glossaryLockJson: data.glossaryLockJson ?? existing.glossaryLockJson,
      unofficialBanner: data.unofficialBanner,
      auditChecksum: data.auditChecksum,
      payloadJson: data.payloadJson,
      version: existing.version + 1,
      updatedAt: new Date(),
    };
    this.rows.set(updated.id, updated);
    return updated;
  }

  async deleteById(teamId: string, id: string): Promise<boolean> {
    const existing = this.rows.get(id);
    if (!existing || existing.teamId !== teamId) return false;
    return this.rows.delete(id);
  }
}

function makeAuthDeps(
  overrides: Partial<AuthDependencies> = {},
): AuthDependencies {
  return {
    async getSessionUserId() {
      return "user_admin_1";
    },
    async findRestrictedToken() {
      return null;
    },
    async findUserTeamMembership(_userId: string, _teamId: string) {
      return {
        role: "ADMIN",
        status: "ACTIVE",
        blockedAt: null,
      };
    },
    ...overrides,
  };
}

describe("R35-F64 VDR Translation Overlay & Glossary Lock", () => {
  it("applies locked M&A glossary terms deterministically (longest phrase first) and enforces unofficial banner", () => {
    const sourceText =
      "A Material Adverse Effect excludes any Material change required by Indemnification law.";
    const render = renderGlossaryLockedOverlay({
      sourceText,
      targetLocale: "fr-FR",
      glossaryLock: {
        enforceExactMatch: true,
        lockedTerms: [
          { sourceTerm: "Material", lockedTranslation: "Important" },
          {
            sourceTerm: "Material Adverse Effect",
            lockedTranslation: "Effet Défavorable Significatif",
          },
          { sourceTerm: "Indemnification", lockedTranslation: "Indemnisation" },
          {
            sourceTerm: "Escrow Account",
            lockedTranslation: "Compte Séquestre",
          },
        ],
      },
      signingSecret: TEST_SECRET,
    });

    assert.equal(render.nonDestructive, true);
    assert.equal(render.unofficialBannerEnforced, true);
    assert.equal(
      render.unofficialBannerText,
      UNOFFICIAL_TRANSLATION_BANNER_TEXT,
    );
    assert.equal(render.targetLocale, "fr-FR");
    assert.equal(
      render.renderedOverlayText,
      "[fr-FR] A Effet Défavorable Significatif excludes any Important change required by Indemnisation law.",
    );
    assert.equal(render.appliedTerms.length, 3);
    assert.equal(render.untranslatedTermsCount, 1);
    assert.equal(render.sourceCharCount, sourceText.length);
  });

  it("computes and verifies canonical HMAC-SHA256 audit checksums and rejects tampering", () => {
    const a = computeOverlayAuditChecksum(
      { teamId: "team_a", version: 1, unofficialBanner: true },
      TEST_SECRET,
    );
    const b = computeOverlayAuditChecksum(
      { unofficialBanner: true, version: 1, teamId: "team_a" },
      TEST_SECRET,
    );
    assert.equal(a, b);
    assert.equal(a.length, 64);
    assert.equal(
      verifyOverlayAuditChecksum(
        { teamId: "team_a", version: 1, unofficialBanner: true },
        a,
        TEST_SECRET,
      ),
      true,
    );
    assert.equal(
      verifyOverlayAuditChecksum(
        { teamId: "team_a", version: 1, unofficialBanner: false },
        a,
        TEST_SECRET,
      ),
      false,
    );
  });

  it("enforces idempotency, optimistic locking (409), tenant isolation, and unofficialBanner=true", async () => {
    const repo = new InMemoryOverlayRepository();
    const service = new VdrTranslationOverlayService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });

    const first = await service.createOverlay({
      teamId: "team_a",
      idempotencyKey: "idem-1",
      documentId: "doc_1",
      targetLocale: "de-DE",
      sourceText: "Indemnification obligations apply.",
      glossaryLock: {
        lockedTerms: [
          {
            sourceTerm: "Indemnification",
            lockedTranslation: "Schadensersatz",
          },
        ],
        enforceExactMatch: true,
      },
      unofficialBanner: false, // Attempt to disable must be ignored
      createdByUserId: "user_1",
    });

    assert.equal(first.idempotentReplay, false);
    assert.equal(first.record.unofficialBanner, true);
    assert.equal(first.event.specversion, "1.0");
    assert.equal(first.event.type, VDR_TRANSLATION_OVERLAY_EVENT_TYPE);

    const replay = await service.createOverlay({
      teamId: "team_a",
      idempotencyKey: "idem-1",
      documentId: "doc_1",
      targetLocale: "de-DE",
      sourceText: "Different text ignored on replay.",
      glossaryLock: { lockedTerms: [] },
      createdByUserId: "user_1",
    });
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.record.id, first.record.id);

    // Tenant isolation: team_b sees nothing from team_a
    const teamBList = await service.listOverlays({ teamId: "team_b" });
    assert.equal(teamBList.items.length, 0);

    // Optimistic lock mismatch -> 409
    await assert.rejects(
      () =>
        service.updateOverlayStatus({
          id: first.record.id,
          teamId: "team_a",
          expectedVersion: 99,
          status: "STALE",
          updatedByUserId: "user_1",
        }),
      (err: unknown) =>
        err instanceof VdrOverlayServiceError && err.httpStatus === 409,
    );

    const updated = await service.updateOverlayStatus({
      id: first.record.id,
      teamId: "team_a",
      expectedVersion: 1,
      status: "STALE",
      unofficialBanner: false,
      updatedByUserId: "user_1",
    });
    assert.equal(updated.record.status, "STALE");
    assert.equal(updated.record.version, 2);
    assert.equal(updated.record.unofficialBanner, true);
  });

  it("opens circuit breaker after 5 failures and returns degraded read state, and rate limits with 429", async () => {
    const repo = new InMemoryOverlayRepository();
    repo.shouldThrowOnList = true;

    const breaker = new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    const service = new VdrTranslationOverlayService({
      repository: repo,
      circuitBreaker: breaker,
      rateLimiter: new TenantTokenBucketRateLimiter(10, 0),
      signingSecret: TEST_SECRET,
    });

    for (let i = 0; i < 5; i++) {
      await assert.rejects(
        () => service.listOverlays({ teamId: "team_cb" }),
        (err: unknown) =>
          err instanceof VdrOverlayServiceError && err.httpStatus === 503,
      );
    }

    // 6th read returns degraded mode cleanly
    const degraded = await service.listOverlays({ teamId: "team_cb" });
    assert.equal(degraded.degraded, true);
    assert.equal(degraded.reason, "CIRCUIT_OPEN");
    assert.deepEqual(degraded.items, []);

    // Rate limit exhaustion -> 429
    const tightLimiter = new TenantTokenBucketRateLimiter(1, 0.1);
    const rlService = new VdrTranslationOverlayService({
      repository: new InMemoryOverlayRepository(),
      rateLimiter: tightLimiter,
      signingSecret: TEST_SECRET,
    });
    await rlService.listOverlays({ teamId: "team_rl" });
    await assert.rejects(
      () => rlService.listOverlays({ teamId: "team_rl" }),
      (err: unknown) =>
        err instanceof VdrOverlayServiceError && err.httpStatus === 429,
    );
  });

  it("handles route endpoints with 200/201/400/401/403/409 and Cache-Control: no-store", async () => {
    const repo = new InMemoryOverlayRepository();
    const service = new VdrTranslationOverlayService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });
    const baseUrl =
      "https://example.test/api/v2/docusend_papermaker/vdr-translation-overlay";

    // 400 validation error
    const badReq = new Request(`${baseUrl}?teamId=`, { method: "GET" });
    const badRes = await handleGetOverlays(badReq, {
      authDeps: makeAuthDeps(),
      service,
    });
    assert.equal(badRes.status, 400);
    assert.equal(badRes.headers.get("cache-control"), "no-store");

    // 401 unauthenticated
    const unauthReq = new Request(`${baseUrl}?teamId=team_a`, {
      method: "GET",
    });
    const unauthRes = await handleGetOverlays(unauthReq, {
      authDeps: makeAuthDeps({
        async getSessionUserId() {
          return null;
        },
      }),
      service,
    });
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    // 403 spoofed header rejected
    const spoofReq = new Request(`${baseUrl}?teamId=team_a`, {
      method: "GET",
      headers: { "x-tenant-id": "team_evil" },
    });
    const spoofRes = await handleGetOverlays(spoofReq, {
      authDeps: makeAuthDeps(),
      service,
    });
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofRes.headers.get("cache-control"), "no-store");

    // 403 insufficient role on POST (MEMBER cannot create)
    const memberPostReq = new Request(baseUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        teamId: "team_a",
        idempotencyKey: "k-member",
        documentId: "doc_1",
        targetLocale: "es-ES",
        sourceText: "Indemnification clause",
        glossaryLock: { lockedTerms: [] },
      }),
    });
    const memberPostRes = await handleCreateOverlay(memberPostReq, {
      authDeps: makeAuthDeps({
        async findUserTeamMembership() {
          return { role: "MEMBER", status: "ACTIVE", blockedAt: null };
        },
      }),
      service,
    });
    assert.equal(memberPostRes.status, 403);

    // 201 create
    const createReq = new Request(baseUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        teamId: "team_a",
        idempotencyKey: "k-create-1",
        documentId: "doc_spa_1",
        targetLocale: "es-ES",
        sourceText: "Indemnification applies to Material Adverse Effect.",
        glossaryLock: {
          lockedTerms: [
            {
              sourceTerm: "Indemnification",
              lockedTranslation: "Indemnización",
            },
            {
              sourceTerm: "Material Adverse Effect",
              lockedTranslation: "Efecto Adverso Material",
            },
          ],
        },
        unofficialBanner: false,
      }),
    });
    const createRes = await handleCreateOverlay(createReq, {
      authDeps: makeAuthDeps(),
      service,
    });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("cache-control"), "no-store");
    const createdBody = (await createRes.json()) as {
      item: { id: string; version: number; unofficialBanner: boolean };
      unofficialBanner: boolean;
      event: { type: string };
    };
    assert.equal(createdBody.unofficialBanner, true);
    assert.equal(createdBody.item.unofficialBanner, true);
    assert.equal(createdBody.event.type, VDR_TRANSLATION_OVERLAY_EVENT_TYPE);

    // 200 list
    const listRes = await handleGetOverlays(
      new Request(`${baseUrl}?teamId=team_a`, { method: "GET" }),
      { authDeps: makeAuthDeps(), service },
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("cache-control"), "no-store");
    const listBody = (await listRes.json()) as { items: unknown[] };
    assert.equal(listBody.items.length, 1);

    // 409 conflict on stale version PATCH
    const conflictRes = await handleUpdateOverlay(
      new Request(baseUrl, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_a",
          id: createdBody.item.id,
          expectedVersion: 9,
          status: "DISABLED",
        }),
      }),
      { authDeps: makeAuthDeps(), service },
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    // 200 PATCH
    const patchRes = await handleUpdateOverlay(
      new Request(baseUrl, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_a",
          id: createdBody.item.id,
          expectedVersion: 1,
          status: "DISABLED",
        }),
      }),
      { authDeps: makeAuthDeps(), service },
    );
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.headers.get("cache-control"), "no-store");

    // 200 DELETE
    const delRes = await handleDeleteOverlay(
      new Request(
        `${baseUrl}?teamId=team_a&id=${encodeURIComponent(createdBody.item.id)}`,
        { method: "DELETE" },
      ),
      { authDeps: makeAuthDeps(), service },
    );
    assert.equal(delRes.status, 200);
    assert.equal(delRes.headers.get("cache-control"), "no-store");
  });
});
