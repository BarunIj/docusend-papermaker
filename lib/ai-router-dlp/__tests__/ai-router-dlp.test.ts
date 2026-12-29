import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import { hashToken } from "@/lib/api/auth/token";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  AiRouterDlpError,
  AiRouterDlpPrismaClientLike,
  AiRouterDlpService,
  AiRoutingTraceRecord,
  AiTenantBudgetLedgerRecord,
  CLOUDEVENT_TYPE_R38_AI_ROUTER_DLP,
  computeAuditChecksum,
  DEFAULT_MODEL_CATALOG,
  PrismaAiRouterDlpRepository,
  redactSensitiveContent,
  resolveSigningSecret,
  selectParetoOptimalModel,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
  verifyAuditChecksum,
} from "../index";
import { createAiRouterDlpHandlers } from "../../../app/api/v2/docusend_papermaker/ai-router-dlp/handlers";
import * as primaryRoute from "../../../app/api/v2/docusend_papermaker/ai-router-dlp/route";
import * as aliasRoute from "../../../app/api/v2/docusend_papermaker/r38-unified-ai-router-dlp-guardrails/route";

const TEST_SECRET = "test-r35-f10-hmac-secret-key-2026";
const SIGNING_ENV_KEYS = [
  "DOCUSEND_AI_ROUTER_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
] as const;

const VALID_TEST_TOKEN = "valid-test-token";

function createMockAuthDeps(options?: {
  sessionUserId?: string | null;
  tokens?: Array<{
    rawToken: string;
    teamId: string;
    userId: string;
    role: string;
    status?: string;
    blockedAt?: Date | null;
    expires?: Date | null;
  }>;
}): AuthDependencies {
  const tokenEntries = options?.tokens ?? [
    {
      rawToken: VALID_TEST_TOKEN,
      teamId: "team_alpha",
      userId: "user_alpha",
      role: "ADMIN",
    },
  ];
  const tokenMap = new Map<
    string,
    {
      teamId: string;
      userId: string;
      subjectType: string;
      mode: string;
      expires: Date | null;
    }
  >();
  const membershipMap = new Map<
    string,
    {
      role: string;
      status: string;
      blockedAt: Date | null;
    }
  >();

  for (const entry of tokenEntries) {
    tokenMap.set(hashToken(entry.rawToken), {
      teamId: entry.teamId,
      userId: entry.userId,
      subjectType: "USER",
      mode: "READ_WRITE",
      expires: entry.expires ?? null,
    });
    membershipMap.set(`${entry.userId}:${entry.teamId}`, {
      role: entry.role,
      status: entry.status ?? "ACTIVE",
      blockedAt: entry.blockedAt ?? null,
    });
  }

  return {
    getSessionUserId: async () => options?.sessionUserId ?? null,
    findRestrictedToken: async (hashedToken: string) =>
      tokenMap.get(hashedToken) ?? null,
    findUserTeamMembership: async (userId: string, teamId: string) =>
      membershipMap.get(`${userId}:${teamId}`) ?? null,
  };
}

function createMockPrismaClient(): {
  client: AiRouterDlpPrismaClientLike;
  traces: Map<string, AiRoutingTraceRecord>;
  ledgers: Map<string, AiTenantBudgetLedgerRecord>;
} {
  const traces = new Map<string, AiRoutingTraceRecord>();
  const ledgers = new Map<string, AiTenantBudgetLedgerRecord>();

  const client: AiRouterDlpPrismaClientLike = {
    aiRoutingTrace: {
      async findFirst(args: Record<string, unknown>) {
        const where = (args.where ?? {}) as Record<string, unknown>;
        for (const t of traces.values()) {
          if (where.id && t.id !== where.id) continue;
          if (where.teamId && t.teamId !== where.teamId) continue;
          if (where.deletedAt === null && t.deletedAt !== null) continue;
          return { ...t };
        }
        return null;
      },
      async findUnique(args: Record<string, unknown>) {
        const where = (args.where ?? {}) as Record<string, unknown>;
        const compound = where.teamId_idempotencyKey as
          { teamId: string; idempotencyKey: string } | undefined;
        if (compound) {
          for (const t of traces.values()) {
            if (
              t.teamId === compound.teamId &&
              t.idempotencyKey === compound.idempotencyKey
            ) {
              return { ...t };
            }
          }
          return null;
        }
        if (typeof where.id === "string") {
          const found = traces.get(where.id);
          return found ? { ...found } : null;
        }
        return null;
      },
      async findMany(args: Record<string, unknown>) {
        const where = (args.where ?? {}) as Record<string, unknown>;
        const take = typeof args.take === "number" ? args.take : 25;
        const results: AiRoutingTraceRecord[] = [];
        for (const t of traces.values()) {
          if (where.teamId && t.teamId !== where.teamId) continue;
          if (where.status && t.status !== where.status) continue;
          if (where.deletedAt === null && t.deletedAt !== null) continue;
          results.push({ ...t });
        }
        results.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        return results.slice(0, take);
      },
      async create(args: Record<string, unknown>) {
        const data = args.data as Record<string, unknown>;
        const now = new Date();
        const record: AiRoutingTraceRecord = {
          id: `cl_trace_${randomUUID()}`,
          teamId: String(data.teamId),
          idempotencyKey: String(data.idempotencyKey),
          selectedModel: String(data.selectedModel),
          paretoScore: Number(data.paretoScore),
          dlpRedactionCount: Number(data.dlpRedactionCount ?? 0),
          promptTokens: Number(data.promptTokens ?? 0),
          completionTokens: Number(data.completionTokens ?? 0),
          estimatedCostMicros: Number(data.estimatedCostMicros ?? 0),
          serverLatencyMs: Number(data.serverLatencyMs ?? 0),
          status: String(data.status ?? "COMPLETED"),
          version: Number(data.version ?? 1),
          auditChecksum: String(data.auditChecksum),
          payloadJson: (data.payloadJson ?? {}) as Record<string, unknown>,
          createdByUserId: String(data.createdByUserId),
          deletedAt: (data.deletedAt as Date | null) ?? null,
          createdAt: now,
          updatedAt: now,
        };
        traces.set(record.id, record);
        return { ...record };
      },
      async update(args: Record<string, unknown>) {
        const where = args.where as { id: string };
        const data = args.data as Record<string, unknown>;
        const existing = traces.get(where.id);
        if (!existing) throw new Error("Trace not found");
        const updated: AiRoutingTraceRecord = {
          ...existing,
          ...(data.status !== undefined ? { status: String(data.status) } : {}),
          ...(data.deletedAt !== undefined
            ? { deletedAt: data.deletedAt as Date | null }
            : {}),
          ...(data.version !== undefined
            ? { version: Number(data.version) }
            : {}),
          ...(data.auditChecksum !== undefined
            ? { auditChecksum: String(data.auditChecksum) }
            : {}),
          ...(data.payloadJson !== undefined
            ? { payloadJson: data.payloadJson as Record<string, unknown> }
            : {}),
          updatedAt: new Date(),
        };
        traces.set(where.id, updated);
        return { ...updated };
      },
      async updateMany(args: Record<string, unknown>) {
        const where = args.where as Record<string, unknown>;
        const data = args.data as Record<string, unknown>;
        let count = 0;
        for (const [id, t] of traces.entries()) {
          if (where.id && t.id !== where.id) continue;
          if (where.teamId && t.teamId !== where.teamId) continue;
          if (where.version !== undefined && t.version !== where.version)
            continue;
          if (where.deletedAt === null && t.deletedAt !== null) continue;
          traces.set(id, {
            ...t,
            ...(data.status !== undefined
              ? { status: String(data.status) }
              : {}),
            ...(data.version !== undefined
              ? { version: Number(data.version) }
              : {}),
            ...(data.auditChecksum !== undefined
              ? { auditChecksum: String(data.auditChecksum) }
              : {}),
            ...(data.payloadJson !== undefined
              ? { payloadJson: data.payloadJson as Record<string, unknown> }
              : {}),
            updatedAt: new Date(),
          });
          count += 1;
        }
        return { count };
      },
    },
    aiTenantBudgetLedger: {
      async findUnique(args: Record<string, unknown>) {
        const where = args.where as { teamId?: string };
        if (!where.teamId) return null;
        const found = ledgers.get(where.teamId);
        return found ? { ...found } : null;
      },
      async create(args: Record<string, unknown>) {
        const data = args.data as Record<string, unknown>;
        const record: AiTenantBudgetLedgerRecord = {
          id: `cl_ledger_${randomUUID()}`,
          teamId: String(data.teamId),
          tokenQuota: Number(data.tokenQuota ?? 100000),
          tokensConsumed: Number(data.tokensConsumed ?? 0),
          costMicrosConsumed: Number(data.costMicrosConsumed ?? 0),
          version: Number(data.version ?? 1),
          auditChecksum: String(data.auditChecksum),
          updatedAt: new Date(),
        };
        ledgers.set(record.teamId, record);
        return { ...record };
      },
      async update(args: Record<string, unknown>) {
        const where = args.where as { teamId: string };
        const data = args.data as Record<string, unknown>;
        const existing = ledgers.get(where.teamId);
        if (!existing) throw new Error("Ledger not found");
        const updated: AiTenantBudgetLedgerRecord = {
          ...existing,
          ...(data.tokenQuota !== undefined
            ? { tokenQuota: Number(data.tokenQuota) }
            : {}),
          ...(data.tokensConsumed !== undefined
            ? { tokensConsumed: Number(data.tokensConsumed) }
            : {}),
          ...(data.costMicrosConsumed !== undefined
            ? { costMicrosConsumed: Number(data.costMicrosConsumed) }
            : {}),
          ...(data.version !== undefined
            ? { version: Number(data.version) }
            : {}),
          ...(data.auditChecksum !== undefined
            ? { auditChecksum: String(data.auditChecksum) }
            : {}),
          updatedAt: new Date(),
        };
        ledgers.set(where.teamId, updated);
        return { ...updated };
      },
      async updateMany(args: Record<string, unknown>) {
        const where = args.where as Record<string, unknown>;
        const data = args.data as Record<string, unknown>;
        let count = 0;
        for (const [teamId, l] of ledgers.entries()) {
          if (where.teamId && l.teamId !== where.teamId) continue;
          if (where.version !== undefined && l.version !== where.version)
            continue;
          ledgers.set(teamId, {
            ...l,
            ...(data.tokenQuota !== undefined
              ? { tokenQuota: Number(data.tokenQuota) }
              : {}),
            ...(data.version !== undefined
              ? { version: Number(data.version) }
              : {}),
            ...(data.auditChecksum !== undefined
              ? { auditChecksum: String(data.auditChecksum) }
              : {}),
            updatedAt: new Date(),
          });
          count += 1;
        }
        return { count };
      },
      async upsert(args: Record<string, unknown>) {
        const where = args.where as { teamId: string };
        const existing = ledgers.get(where.teamId);
        if (existing) {
          return client.aiTenantBudgetLedger.update({
            where,
            data: args.update,
          });
        }
        return client.aiTenantBudgetLedger.create({ data: args.create });
      },
    },
    async $transaction<T>(fn: (tx: AiRouterDlpPrismaClientLike) => Promise<T>) {
      return fn(client);
    },
  };

  return { client, traces, ledgers };
}

function authHeaders(
  overrides?: Record<string, string>,
): Record<string, string> {
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${VALID_TEST_TOKEN}`,
    ...(overrides ?? {}),
  };
}

describe("R35-F10 Unified AI Router & DLP Guardrails", () => {
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of SIGNING_ENV_KEYS) {
      savedEnv[key] = process.env[key];
    }
    process.env.DOCUSEND_AI_ROUTER_SIGNING_SECRET = TEST_SECRET;
  });

  afterEach(() => {
    for (const key of SIGNING_ENV_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
  });

  it("throws MISSING_SIGNING_SECRET when no env signing secret is set (zero hardcoded fallback)", () => {
    const emptyEnv: NodeJS.ProcessEnv = {};
    assert.throws(
      () => resolveSigningSecret(SIGNING_ENV_KEYS, emptyEnv),
      (err: unknown) => {
        assert(err instanceof AiRouterDlpError);
        assert.equal(err.code, "MISSING_SIGNING_SECRET");
        assert.equal(err.status, 500);
        return true;
      },
    );

    const checksum = computeAuditChecksum(
      { a: 1, b: "two" },
      { env: { NEXTAUTH_SECRET: "fallback-from-env-only" } },
    );
    assert.equal(
      verifyAuditChecksum({ b: "two", a: 1 }, checksum, {
        env: { NEXTAUTH_SECRET: "fallback-from-env-only" },
      }),
      true,
    );
    assert.equal(
      verifyAuditChecksum({ b: "tampered", a: 1 }, checksum, {
        env: { NEXTAUTH_SECRET: "fallback-from-env-only" },
      }),
      false,
    );
  });

  it("redacts emails, SSNs, credit cards, and sk_live_/ghp_/AKIA API keys without persisting raw PII", async () => {
    const rawEmail = "ceo.secret@acme-corp.io";
    const rawSsn = "123-45-6789";
    const rawCard = "4111-1111-1111-1111";
    const rawStripe = ["sk", "live", "51N9xYzAbCdEfGhIjKlMnOpQr"].join("_");
    const rawGithub = ["ghp", "1234567890abcdef1234567890abcdef"].join("_");
    const rawAws = ["AKIA", "IOSFODNN7EXAMPLE"].join("");

    const rawPrompt = `Email ${rawEmail}, SSN ${rawSsn}, Card ${rawCard}, keys: ${rawStripe} ${rawGithub} ${rawAws}`;
    const scan = redactSensitiveContent(rawPrompt);

    assert.equal(scan.redactionCount, 6);
    assert.equal(scan.redactedText.includes(rawEmail), false);
    assert.equal(scan.redactedText.includes(rawSsn), false);
    assert.equal(scan.redactedText.includes(rawCard), false);
    assert.equal(scan.redactedText.includes(rawStripe), false);
    assert.equal(scan.redactedText.includes(rawGithub), false);
    assert.equal(scan.redactedText.includes(rawAws), false);

    const { client, traces } = createMockPrismaClient();
    const repo = new PrismaAiRouterDlpRepository(client);
    const service = new AiRouterDlpService({ repository: repo });

    const res = await service.routeAndRecord(
      { userId: "u1", teamId: "team_dlp", role: "ADMIN" },
      {
        idempotencyKey: "dlp-test-1",
        prompt: rawPrompt,
        completionTokensEstimate: 64,
        degradedMode: false,
        cooledDownModels: [],
      },
    );

    const persisted = traces.get(res.trace.id);
    assert.ok(persisted);
    const serializedTrace = JSON.stringify(persisted);
    const serializedEvent = JSON.stringify(res.cloudEvent);

    for (const secretValue of [
      rawEmail,
      rawSsn,
      rawCard,
      rawStripe,
      rawGithub,
      rawAws,
    ]) {
      assert.equal(serializedTrace.includes(secretValue), false);
      assert.equal(serializedEvent.includes(secretValue), false);
    }
    assert.equal(persisted.dlpRedactionCount, 6);
    assert.equal(res.cloudEvent.specversion, "1.0");
    assert.equal(res.cloudEvent.type, CLOUDEVENT_TYPE_R38_AI_ROUTER_DLP);
  });

  it("strictly filters ALL cooled-down models even in degradedMode and returns 503 when all models are cooled down", () => {
    const selection = selectParetoOptimalModel({
      catalog: DEFAULT_MODEL_CATALOG,
      cooledDownModelIds: ["gemini-2.5-flash", "gpt-4.1-mini"],
      degradedMode: true,
    });
    assert.notEqual(selection.selectedModel.id, "gemini-2.5-flash");
    assert.notEqual(selection.selectedModel.id, "gpt-4.1-mini");
    assert.deepEqual(
      selection.excludedCooledDownModels.sort(),
      ["gemini-2.5-flash", "gpt-4.1-mini"].sort(),
    );

    assert.throws(
      () =>
        selectParetoOptimalModel({
          catalog: DEFAULT_MODEL_CATALOG,
          cooledDownModelIds: DEFAULT_MODEL_CATALOG.map((m) => m.id),
          degradedMode: true,
        }),
      (err: unknown) => {
        assert(err instanceof AiRouterDlpError);
        assert.equal(err.code, "ALL_MODELS_IN_COOLDOWN");
        assert.equal(err.status, 503);
        return true;
      },
    );
  });

  it("keeps AiTenantBudgetLedger strictly immutable on DELETE (soft-delete only, never refunds tokensConsumed)", async () => {
    const { client, ledgers } = createMockPrismaClient();
    const repo = new PrismaAiRouterDlpRepository(client);
    const service = new AiRouterDlpService({
      repository: repo,
      defaultTokenQuota: 5000,
    });
    const handlers = createAiRouterDlpHandlers({
      service,
      authDeps: createMockAuthDeps(),
    });

    const postRes = await handlers.handlePost(
      new Request(
        "https://app.example.com/api/v2/docusend_papermaker/ai-router-dlp",
        {
          method: "POST",
          headers: authHeaders(),
          body: JSON.stringify({
            teamId: "team_alpha",
            idempotencyKey: "delete-immutable-1",
            prompt: "Draft a clean compliance summary.",
            completionTokensEstimate: 400,
            clientReportedLatencyMs: 999999,
          }),
        },
      ),
    );

    assert.equal(postRes.status, 201);
    assert.equal(postRes.headers.get("cache-control"), "no-store");
    const created = (await postRes.json()) as {
      trace: AiRoutingTraceRecord;
      ledger: AiTenantBudgetLedgerRecord;
    };

    assert.ok(created.trace.serverLatencyMs >= 1);
    assert.ok(created.trace.serverLatencyMs < 10_000);

    const consumedBeforeDelete = created.ledger.tokensConsumed;
    const costBeforeDelete = created.ledger.costMicrosConsumed;
    assert.ok(consumedBeforeDelete > 400);

    const delRes = await handlers.handleDelete(
      new Request(
        `https://app.example.com/api/v2/docusend_papermaker/ai-router-dlp?id=${created.trace.id}&teamId=team_alpha`,
        {
          method: "DELETE",
          headers: authHeaders(),
        },
      ),
    );
    assert.equal(delRes.status, 200);
    assert.equal(delRes.headers.get("cache-control"), "no-store");
    const deleted = (await delRes.json()) as {
      trace: AiRoutingTraceRecord;
      ledger: AiTenantBudgetLedgerRecord;
      cloudEvent: {
        specversion: string;
        type: string;
        data: { budgetRefunded: boolean };
      };
    };

    assert.ok(deleted.trace.deletedAt !== null);
    assert.equal(deleted.trace.status, "ARCHIVED");
    assert.equal(deleted.ledger.tokensConsumed, consumedBeforeDelete);
    assert.equal(deleted.ledger.costMicrosConsumed, costBeforeDelete);
    assert.equal(
      ledgers.get("team_alpha")?.tokensConsumed,
      consumedBeforeDelete,
    );
    assert.equal(deleted.cloudEvent.specversion, "1.0");
    assert.equal(deleted.cloudEvent.type, CLOUDEVENT_TYPE_R38_AI_ROUTER_DLP);
    assert.equal(deleted.cloudEvent.data.budgetRefunded, false);
  });

  it("enforces 429 TOKEN_BUDGET_EXHAUSTED, 400 Zod validation, 401/403 auth, 409 optimistic locking, and SSE GET", async () => {
    const { client } = createMockPrismaClient();
    const repo = new PrismaAiRouterDlpRepository(client);
    const service = new AiRouterDlpService({
      repository: repo,
      defaultTokenQuota: 300,
    });
    const handlers = createAiRouterDlpHandlers({
      service,
      authDeps: createMockAuthDeps(),
    });

    // 401 Unauthenticated
    const unauthRes = await handlers.handleGet(
      new Request(
        "https://app.example.com/api/v2/docusend_papermaker/ai-router-dlp",
      ),
    );
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    // 403 Cross-tenant access
    const crossTenantRes = await handlers.handleGet(
      new Request(
        "https://app.example.com/api/v2/docusend_papermaker/ai-router-dlp?teamId=team_other",
        { headers: authHeaders() },
      ),
    );
    assert.equal(crossTenantRes.status, 403);
    assert.equal(crossTenantRes.headers.get("cache-control"), "no-store");

    // 400 Zod validation error
    const badPostRes = await handlers.handlePost(
      new Request(
        "https://app.example.com/api/v2/docusend_papermaker/ai-router-dlp",
        {
          method: "POST",
          headers: authHeaders(),
          body: JSON.stringify({
            idempotencyKey: "",
            prompt: "",
          }),
        },
      ),
    );
    assert.equal(badPostRes.status, 400);

    // 201 Valid creation consuming ~210 tokens out of 300 quota
    const okPostRes = await handlers.handlePost(
      new Request(
        "https://app.example.com/api/v2/docusend_papermaker/ai-router-dlp",
        {
          method: "POST",
          headers: authHeaders(),
          body: JSON.stringify({
            teamId: "team_alpha",
            idempotencyKey: "budget-1",
            prompt: "Short valid prompt.",
            completionTokensEstimate: 200,
          }),
        },
      ),
    );
    assert.equal(okPostRes.status, 201);
    const okData = (await okPostRes.json()) as {
      trace: AiRoutingTraceRecord;
      idempotentReplay: boolean;
    };
    assert.equal(okData.idempotentReplay, false);

    // Idempotent replay returns 200 without double-charging budget
    const replayRes = await handlers.handlePost(
      new Request(
        "https://app.example.com/api/v2/docusend_papermaker/ai-router-dlp",
        {
          method: "POST",
          headers: authHeaders(),
          body: JSON.stringify({
            teamId: "team_alpha",
            idempotencyKey: "budget-1",
            prompt: "Short valid prompt.",
            completionTokensEstimate: 200,
          }),
        },
      ),
    );
    assert.equal(replayRes.status, 200);
    const replayData = (await replayRes.json()) as {
      idempotentReplay: boolean;
    };
    assert.equal(replayData.idempotentReplay, true);

    // 429 TOKEN_BUDGET_EXHAUSTED on second distinct request exceeding remaining quota
    const exhaustedRes = await handlers.handlePost(
      new Request(
        "https://app.example.com/api/v2/docusend_papermaker/ai-router-dlp",
        {
          method: "POST",
          headers: authHeaders(),
          body: JSON.stringify({
            teamId: "team_alpha",
            idempotencyKey: "budget-2",
            prompt: "Second prompt exceeding quota.",
            completionTokensEstimate: 200,
          }),
        },
      ),
    );
    assert.equal(exhaustedRes.status, 429);
    const exhaustedBody = (await exhaustedRes.json()) as {
      error: { code: string };
    };
    assert.equal(exhaustedBody.error.code, "TOKEN_BUDGET_EXHAUSTED");

    // 409 Optimistic locking version conflict on PATCH
    const conflictRes = await handlers.handlePatch(
      new Request(
        "https://app.example.com/api/v2/docusend_papermaker/ai-router-dlp",
        {
          method: "PATCH",
          headers: authHeaders(),
          body: JSON.stringify({
            teamId: "team_alpha",
            id: okData.trace.id,
            expectedVersion: 99,
            status: "BLOCKED",
          }),
        },
      ),
    );
    assert.equal(conflictRes.status, 409);

    // 200 SSE stream on GET ?stream=1
    const sseRes = await handlers.handleGet(
      new Request(
        "https://app.example.com/api/v2/docusend_papermaker/ai-router-dlp?stream=1",
        {
          method: "GET",
          headers: authHeaders({ Accept: "text/event-stream" }),
        },
      ),
    );
    assert.equal(sseRes.status, 200);
    assert.equal(sseRes.headers.get("cache-control"), "no-store");
    assert.ok(
      (sseRes.headers.get("content-type") ?? "").includes("text/event-stream"),
    );
    const sseBody = await sseRes.text();
    assert.ok(sseBody.includes("event: trace.snapshot"));
    assert.ok(sseBody.includes("event: cloud_event"));
    assert.ok(sseBody.includes(CLOUDEVENT_TYPE_R38_AI_ROUTER_DLP));
  });

  it("rejects spoofed x-user-id / x-team-id / x-user-role headers without a valid session or RestrictedToken with 401", async () => {
    const { client } = createMockPrismaClient();
    const repo = new PrismaAiRouterDlpRepository(client);
    const service = new AiRouterDlpService({ repository: repo });
    const handlers = createAiRouterDlpHandlers({
      service,
      authDeps: createMockAuthDeps(),
    });

    const spoofedHeaders = {
      "Content-Type": "application/json",
      "x-user-id": "user_alpha",
      "x-team-id": "team_alpha",
      "x-user-role": "ADMIN",
      "x-actor-verified": "true",
    };

    const getRes = await handlers.handleGet(
      new Request(
        "https://app.example.com/api/v2/docusend_papermaker/ai-router-dlp?teamId=team_alpha",
        { method: "GET", headers: spoofedHeaders },
      ),
    );
    assert.equal(getRes.status, 401);
    assert.equal(getRes.headers.get("cache-control"), "no-store");

    const postRes = await handlers.handlePost(
      new Request(
        "https://app.example.com/api/v2/docusend_papermaker/ai-router-dlp",
        {
          method: "POST",
          headers: spoofedHeaders,
          body: JSON.stringify({
            teamId: "team_alpha",
            idempotencyKey: "spoof-attempt-1",
            prompt: "Attempt spoofed auth.",
            completionTokensEstimate: 50,
          }),
        },
      ),
    );
    assert.equal(postRes.status, 401);
    assert.equal(postRes.headers.get("cache-control"), "no-store");

    const noTeamRes = await handlers.handleGet(
      new Request(
        "https://app.example.com/api/v2/docusend_papermaker/ai-router-dlp",
        { method: "GET", headers: spoofedHeaders },
      ),
    );
    assert.equal(noTeamRes.status, 401);
    assert.equal(noTeamRes.headers.get("cache-control"), "no-store");
  });

  it("enforces per-tenant token-bucket rate limiter, circuit breaker, and route export surface", () => {
    const limiter = new TenantTokenBucketLimiter({
      capacity: 2,
      refillPerSecond: 0,
    });
    limiter.consume("team_rl", 1, 1000);
    limiter.consume("team_rl", 1, 1000);
    assert.throws(
      () => limiter.consume("team_rl", 1, 1000),
      (err: unknown) => {
        assert(err instanceof AiRouterDlpError);
        assert.equal(err.code, "RATE_LIMIT_EXCEEDED");
        assert.equal(err.status, 429);
        return true;
      },
    );

    const breaker = new TenantCircuitBreaker({
      failureThreshold: 2,
      resetTimeoutMs: 5000,
    });
    breaker.recordFailure("team_cb", 1000);
    breaker.assertClosed("team_cb", 1000);
    breaker.recordFailure("team_cb", 1000);
    assert.throws(
      () => breaker.assertClosed("team_cb", 2000),
      (err: unknown) => {
        assert(err instanceof AiRouterDlpError);
        assert.equal(err.code, "CIRCUIT_BREAKER_OPEN");
        assert.equal(err.status, 503);
        return true;
      },
    );
    breaker.assertClosed("team_cb", 7000);
    assert.equal(breaker.getState("team_cb").state, "HALF_OPEN");

    const expectedKeys = ["DELETE", "GET", "PATCH", "POST", "dynamic"];
    assert.deepEqual(Object.keys(primaryRoute).sort(), expectedKeys);
    assert.deepEqual(Object.keys(aliasRoute).sort(), expectedKeys);
    assert.equal(primaryRoute.dynamic, "force-dynamic");
    assert.equal(aliasRoute.GET, primaryRoute.GET);
  });
});
