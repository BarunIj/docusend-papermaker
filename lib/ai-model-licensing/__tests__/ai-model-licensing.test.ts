import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createAiModelLicensingHandlers } from "../../../app/api/v2/docusend_papermaker/ai-model-licensing/handlers";
import {
  computeAuditDigestHex,
  resolveSigningSecret,
  safeCompareHex,
} from "../crypto";
import {
  InMemoryAiModelLicensingRepository,
  PrismaAiModelLicensingRepository,
} from "../repository";
import {
  AiModelLicensingService,
  calculateUnitEconomics,
  evaluateLicensePolicy,
} from "../service";
import { EnvConfigError } from "../types";

const TEST_ENV = {
  AI_MODEL_LICENSING_SECRET: "test-secret-r35-f79-ai-model-licensing-2026",
};

function makeAuthDeps(overrides?: {
  userId?: string | null;
  role?: string;
  teamId?: string;
}) {
  return {
    getSessionUserId: async () =>
      overrides?.userId === undefined ? "user_1" : overrides.userId,
    findRestrictedToken: async () => null,
    findUserTeamMembership: async (
      _userId: string,
      requestedTeamId: string,
    ) => {
      if (overrides?.teamId && requestedTeamId !== overrides.teamId) {
        return null;
      }
      return {
        role: overrides?.role ?? "ADMIN",
        status: "ACTIVE",
        blockedAt: null,
      };
    },
  };
}

describe("R35-F79: Open-Weight AI Model Research & Licensing Audit", () => {
  it("exports PrismaAiModelLicensingRepository as production repository", () => {
    const repo = new PrismaAiModelLicensingRepository();
    assert.equal(typeof repo.createAudit, "function");
    assert.equal(typeof repo.findAuditById, "function");
    assert.equal(typeof repo.updateAuditWithVersion, "function");
    assert.equal(typeof repo.deleteAuditCascade, "function");
    assert.equal(typeof repo.appendUsageEvent, "function");
  });

  it("fails closed with 500 EnvConfigError when signing secret is missing", async () => {
    assert.throws(
      () =>
        resolveSigningSecret(
          [
            "AI_MODEL_LICENSING_SECRET",
            "DOCUSEND_SIGNING_SECRET",
            "NEXTAUTH_SECRET",
          ],
          {},
        ),
      (err: unknown) => err instanceof EnvConfigError && err.httpStatus === 500,
    );

    const repo = new InMemoryAiModelLicensingRepository();
    const service = new AiModelLicensingService({
      repository: repo,
      env: {},
    });
    const handlers = createAiModelLicensingHandlers({
      service,
      authDeps: makeAuthDeps(),
    });

    const req = new Request(
      "https://example.test/api/v2/docusend_papermaker/ai-model-licensing",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          teamId: "team_a",
          modelId: "Granite-Docling-V2-2B",
          modality: "VISION_DOCUMENT",
          weightLicense: "Apache-2.0",
          deploymentTier: "BALANCED_L40S",
          vramGb: 8,
        }),
      },
    );
    const res = await handlers.POST(req);
    assert.equal(res.status, 500);
    const body = await res.json();
    assert.equal(body.error, "ENV_CONFIG_ERROR");
  });

  it("computes deterministic HMAC-SHA256 digests with timing-safe comparison", () => {
    const secret = TEST_ENV.AI_MODEL_LICENSING_SECRET;
    const d1 = computeAuditDigestHex(secret, {
      teamId: "team_a",
      modelId: "Granite-Docling-V2-2B",
      modality: "VISION_DOCUMENT",
      weightLicense: "Apache-2.0",
      commercialSafe: true,
      deploymentTier: "BALANCED_L40S",
      vramGb: 8,
      costPer1kDocsUsd: 0.3893,
      grossMarginPct: 84.43,
      status: "APPROVED",
      version: 1,
    });
    const d2 = computeAuditDigestHex(secret, {
      teamId: "team_a",
      modelId: "Granite-Docling-V2-2B",
      modality: "VISION_DOCUMENT",
      weightLicense: "Apache-2.0",
      commercialSafe: true,
      deploymentTier: "BALANCED_L40S",
      vramGb: 8,
      costPer1kDocsUsd: 0.3893,
      grossMarginPct: 84.43,
      status: "APPROVED",
      version: 1,
    });
    assert.equal(safeCompareHex(d1, d2), true);
    assert.equal(safeCompareHex(d1, "00".repeat(32)), false);
  });

  it("approves commercial-safe Apache-2.0/MIT models and calculates GPU unit economics", () => {
    const apache = evaluateLicensePolicy("Granite-Docling-V2-2B", "Apache-2.0");
    assert.equal(apache.commercialSafe, true);
    assert.equal(apache.quarantined, false);

    const mit = evaluateLicensePolicy("LightGBM", "MIT");
    assert.equal(mit.commercialSafe, true);

    const a40 = calculateUnitEconomics({
      deploymentTier: "BUDGET_A40",
      vramGb: 8,
    });
    assert.equal(a40.hourlyRateUsd, 0.59);
    assert.ok(a40.costPer1kDocsUsd > 0);
    assert.ok(a40.grossMarginPct > 0);

    const l40s = calculateUnitEconomics({
      deploymentTier: "BALANCED_L40S",
      vramGb: 24,
    });
    assert.equal(l40s.hourlyRateUsd, 1.09);

    const h100 = calculateUnitEconomics({
      deploymentTier: "ENTERPRISE_H100",
      vramGb: 80,
    });
    assert.equal(h100.hourlyRateUsd, 2.89);
  });

  it("hard-blocks quarantined license traps with 403 QUARANTINED_MODEL_LICENSE", async () => {
    const repo = new InMemoryAiModelLicensingRepository();
    const service = new AiModelLicensingService({
      repository: repo,
      env: TEST_ENV,
    });
    const handlers = createAiModelLicensingHandlers({
      service,
      authDeps: makeAuthDeps(),
    });

    const traps = [
      { modelId: "TabPFN-2.5", weightLicense: "Apache-2.0" },
      { modelId: "TabPFN-3.5", weightLicense: "MIT" },
      { modelId: "Jina-Reranker-v3.5", weightLicense: "CC-BY-NC-4.0" },
      { modelId: "Chandra-OCR", weightLicense: "OpenRAIL-M-2M-Cap" },
      { modelId: "Custom-Model", weightLicense: "Custom-Non-Commercial-v1" },
    ];

    for (const trap of traps) {
      const req = new Request(
        "https://example.test/api/v2/docusend_papermaker/ai-model-licensing",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            modelId: trap.modelId,
            modality: "TEXT_REASONING",
            weightLicense: trap.weightLicense,
            deploymentTier: "BALANCED_L40S",
            vramGb: 16,
          }),
        },
      );
      const res = await handlers.POST(req);
      assert.equal(res.status, 403);
      assert.equal(res.headers.get("cache-control"), "no-store");
      const body = await res.json();
      assert.equal(body.error, "QUARANTINED_MODEL_LICENSE");
    }
  });

  it("enforces real authentication (401/403) and Zod validation (400)", async () => {
    const repo = new InMemoryAiModelLicensingRepository();
    const service = new AiModelLicensingService({
      repository: repo,
      env: TEST_ENV,
    });

    const unauthHandlers = createAiModelLicensingHandlers({
      service,
      authDeps: makeAuthDeps({ userId: null }),
    });
    const res401 = await unauthHandlers.GET(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/ai-model-licensing?teamId=team_a",
      ),
    );
    assert.equal(res401.status, 401);

    const memberHandlers = createAiModelLicensingHandlers({
      service,
      authDeps: makeAuthDeps({ role: "MEMBER" }),
    });
    const res403 = await memberHandlers.POST(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/ai-model-licensing",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            modelId: "Qwen3.5-4B",
            modality: "TEXT_EXTRACTION",
            weightLicense: "Apache-2.0",
            deploymentTier: "BUDGET_A40",
            vramGb: 10,
          }),
        },
      ),
    );
    assert.equal(res403.status, 403);

    const adminHandlers = createAiModelLicensingHandlers({
      service,
      authDeps: makeAuthDeps({ role: "ADMIN" }),
    });
    const res400 = await adminHandlers.POST(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/ai-model-licensing",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            modelId: "",
            vramGb: -5,
          }),
        },
      ),
    );
    assert.equal(res400.status, 400);
  });

  it("supports idempotency replay, optimistic locking (409), and cascading delete", async () => {
    const repo = new InMemoryAiModelLicensingRepository();
    const service = new AiModelLicensingService({
      repository: repo,
      env: TEST_ENV,
    });
    const handlers = createAiModelLicensingHandlers({
      service,
      authDeps: makeAuthDeps(),
    });

    const createPayload = {
      teamId: "team_a",
      modelId: "Qwen3-30B-A3B",
      modality: "TEXT_REASONING",
      weightLicense: "Apache-2.0",
      deploymentTier: "BALANCED_L40S",
      vramGb: 24,
    };

    const first = await handlers.POST(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/ai-model-licensing",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "idem-qwen3-1",
          },
          body: JSON.stringify(createPayload),
        },
      ),
    );
    assert.equal(first.status, 201);
    const firstBody = await first.json();
    const auditId = firstBody.audit.id as string;

    const replay = await handlers.POST(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/ai-model-licensing",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "idem-qwen3-1",
          },
          body: JSON.stringify(createPayload),
        },
      ),
    );
    assert.equal(replay.status, 200);
    const replayBody = await replay.json();
    assert.equal(replayBody.idempotentReplay, true);
    assert.equal(replayBody.audit.id, auditId);

    const patchOk = await handlers.PATCH(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/ai-model-licensing",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            id: auditId,
            expectedVersion: 1,
            deploymentTier: "ENTERPRISE_H100",
          }),
        },
      ),
    );
    assert.equal(patchOk.status, 200);

    const patchStale = await handlers.PATCH(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/ai-model-licensing",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            id: auditId,
            expectedVersion: 1,
            deploymentTier: "BUDGET_A40",
          }),
        },
      ),
    );
    assert.equal(patchStale.status, 409);

    const delRes = await handlers.DELETE(
      new Request(
        `https://example.test/api/v2/docusend_papermaker/ai-model-licensing?teamId=team_a&id=${encodeURIComponent(auditId)}`,
        { method: "DELETE" },
      ),
    );
    assert.equal(delRes.status, 200);

    const afterDel = await handlers.GET(
      new Request(
        `https://example.test/api/v2/docusend_papermaker/ai-model-licensing?teamId=team_a&auditId=${encodeURIComponent(auditId)}`,
      ),
    );
    assert.equal(afterDel.status, 404);
    const remainingEvents = await repo.listUsageEvents({
      teamId: "team_a",
      auditId,
    });
    assert.equal(remainingEvents.length, 0);
  });

  it("enforces per-tenant rate limit (429) and sliding-window circuit breaker (503)", async () => {
    let clock = 1_000_000;
    const repo = new InMemoryAiModelLicensingRepository();
    const service = new AiModelLicensingService({
      repository: repo,
      env: TEST_ENV,
      rateLimitCapacity: 2,
      rateLimitRefillPerSec: 1,
      circuitBreakerThreshold: 5,
      circuitBreakerWindowMs: 30_000,
      now: () => clock,
    });
    const handlers = createAiModelLicensingHandlers({
      service,
      authDeps: makeAuthDeps(),
    });

    const getReq = () =>
      new Request(
        "https://example.test/api/v2/docusend_papermaker/ai-model-licensing?teamId=team_rl",
      );

    assert.equal((await handlers.GET(getReq())).status, 200);
    assert.equal((await handlers.GET(getReq())).status, 200);
    const res429 = await handlers.GET(getReq());
    assert.equal(res429.status, 429);
    assert.ok(res429.headers.get("retry-after"));

    // Advance clock to refill tokens, then trigger 5 failures inside 30s window
    clock += 10_000;
    for (let i = 0; i < 5; i += 1) {
      service.recordInfrastructureFailure("team_rl");
    }
    const res503 = await handlers.GET(getReq());
    assert.equal(res503.status, 503);
    const body503 = await res503.json();
    assert.equal(body503.error, "CIRCUIT_BREAKER_OPEN");

    // Tenant isolation: team_b remains healthy
    const resTeamB = await handlers.GET(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/ai-model-licensing?teamId=team_b",
      ),
    );
    assert.equal(resTeamB.status, 200);
  });
});
