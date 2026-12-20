import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  handleDeleteMcpGateway,
  handleGetMcpGateway,
  handlePatchMcpGateway,
  handlePostMcpGateway,
  type McpGatewayHandlerDeps,
} from "@/app/api/v2/docusend_papermaker/mcp-gateway/handlers";
import {
  InMemoryMcpGatewayRepository,
  MCP_CLOUDEVENT_TYPE,
  McpGatewayError,
  McpGatewayService,
  PrismaMcpGatewayRepository,
  signCapabilityToken,
  verifyAuditChecksum,
  type McpCapabilityTokenClaims,
  type PrismaMcpToolInvocationDelegate,
} from "@/lib/mcp-gateway";

const BASE_URL =
  "https://app.docusend.test/api/v2/docusend_papermaker/mcp-gateway";
const TEST_SECRET = "test-r35-f12-mcp-signing-secret-0123456789abcdef";

function buildAuthDeps(overrides?: {
  userId?: string | null;
  role?: string;
  status?: string;
  blockedAt?: Date | null;
  tokenTeamId?: string;
}): Partial<AuthDependencies> {
  const userId =
    overrides?.userId === undefined ? "user_admin_1" : overrides.userId;
  const role = overrides?.role ?? "ADMIN";
  const status = overrides?.status ?? "ACTIVE";
  const blockedAt = overrides?.blockedAt ?? null;
  return {
    async getSessionUserId() {
      return userId;
    },
    async findRestrictedToken(hashedToken: string) {
      if (!hashedToken || overrides?.userId === null) {
        return null;
      }
      return {
        teamId: overrides?.tokenTeamId ?? "team_alpha",
        userId: userId ?? "user_token_1",
        subjectType: "USER",
        mode: "API",
        expires: new Date(Date.now() + 3_600_000),
      };
    },
    async findUserTeamMembership(uid: string, tid: string) {
      if (!uid || !tid) return null;
      return { role, status, blockedAt };
    },
  };
}

function makeSignedToken(
  overrides?: Partial<McpCapabilityTokenClaims>,
): string {
  const nowSec = Math.floor(Date.now() / 1000);
  return signCapabilityToken({
    teamId: overrides?.teamId ?? "team_alpha",
    sub: overrides?.sub ?? "agent_r22_doc_reader",
    allowedTools: overrides?.allowedTools ?? [
      "document.read",
      "document.export",
    ],
    scopes: overrides?.scopes ?? ["mcp:document:read", "mcp:document:export"],
    iat: overrides?.iat ?? nowSec - 10,
    exp: overrides?.exp ?? nowSec + 600,
    jti: overrides?.jti ?? "jti_r22_0001",
  });
}

describe("R35-F12 Typed MCP Server & Tool-Schema Contract", () => {
  const originalEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    originalEnv.DOCUSEND_MCP_SIGNING_SECRET =
      process.env.DOCUSEND_MCP_SIGNING_SECRET;
    originalEnv.DOCUSEND_SIGNING_SECRET = process.env.DOCUSEND_SIGNING_SECRET;
    originalEnv.NEXTAUTH_SECRET = process.env.NEXTAUTH_SECRET;
    process.env.DOCUSEND_MCP_SIGNING_SECRET = TEST_SECRET;
  });

  afterEach(() => {
    for (const key of [
      "DOCUSEND_MCP_SIGNING_SECRET",
      "DOCUSEND_SIGNING_SECRET",
      "NEXTAUTH_SECRET",
    ]) {
      if (originalEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = originalEnv[key];
      }
    }
  });

  it("invokes PrismaMcpGatewayRepository delegates cleanly and enforces optimistic lock 409", async () => {
    const calls: string[] = [];
    const now = new Date();
    const storedRow = {
      id: "inv_prisma_1",
      teamId: "team_alpha",
      idempotencyKey: "idem_prisma_001",
      toolName: "document.read",
      capabilityTokenHash: "a".repeat(64),
      approvalStatus: "PENDING_APPROVAL",
      status: "PENDING_APPROVAL",
      version: 1,
      auditChecksum: "b".repeat(64),
      payloadJson: {
        args: { documentId: "doc_1" },
        capabilitySubject: "agent_1",
        capabilityScopes: ["mcp:document:read"],
        capabilityJti: "jti_1",
      },
      createdByUserId: "user_admin_1",
      createdAt: now,
      updatedAt: now,
    };

    let updateShouldConflict = false;
    const delegate: PrismaMcpToolInvocationDelegate = {
      async findFirst(args) {
        calls.push(`findFirst:${JSON.stringify(args.where)}`);
        return storedRow;
      },
      async findUnique(args) {
        calls.push(`findUnique:${JSON.stringify(args.where)}`);
        return storedRow;
      },
      async findMany(args) {
        calls.push(`findMany:${JSON.stringify(args.where)}`);
        return [storedRow];
      },
      async create(args) {
        calls.push(`create:${String(args.data.toolName)}`);
        return storedRow;
      },
      async updateMany(args) {
        calls.push(`updateMany:v${String(args.where.version)}`);
        if (updateShouldConflict) {
          return { count: 0 };
        }
        storedRow.version = Number(args.data.version);
        storedRow.approvalStatus = String(args.data.approvalStatus);
        storedRow.status = String(args.data.status);
        return { count: 1 };
      },
      async deleteMany(args) {
        calls.push(`deleteMany:${String(args.where.id)}`);
        return { count: 1 };
      },
    };

    const repo = new PrismaMcpGatewayRepository({
      mcpToolInvocation: delegate,
    });

    const created = await repo.create({
      teamId: "team_alpha",
      idempotencyKey: "idem_prisma_001",
      toolName: "document.read",
      capabilityTokenHash: storedRow.capabilityTokenHash,
      approvalStatus: "PENDING_APPROVAL",
      status: "PENDING_APPROVAL",
      version: 1,
      auditChecksum: storedRow.auditChecksum,
      payloadJson: storedRow.payloadJson,
      createdByUserId: "user_admin_1",
    });
    assert.equal(created.id, "inv_prisma_1");

    const byKey = await repo.findByIdempotencyKey(
      "team_alpha",
      "idem_prisma_001",
    );
    assert.equal(byKey?.id, "inv_prisma_1");

    const listed = await repo.listByTeam("team_alpha", {
      status: "PENDING_APPROVAL",
      limit: 10,
    });
    assert.equal(listed.length, 1);

    const updated = await repo.updateWithOptimisticLock({
      teamId: "team_alpha",
      id: "inv_prisma_1",
      expectedVersion: 1,
      approvalStatus: "APPROVED",
      status: "APPROVED",
      auditChecksum: "c".repeat(64),
      payloadJson: storedRow.payloadJson,
    });
    assert.equal(updated.version, 2);
    assert.equal(updated.approvalStatus, "APPROVED");

    updateShouldConflict = true;
    await assert.rejects(
      () =>
        repo.updateWithOptimisticLock({
          teamId: "team_alpha",
          id: "inv_prisma_1",
          expectedVersion: 1,
          approvalStatus: "EXECUTED",
          status: "EXECUTED",
          auditChecksum: "d".repeat(64),
          payloadJson: storedRow.payloadJson,
        }),
      (err: unknown) =>
        err instanceof McpGatewayError &&
        err.httpStatus === 409 &&
        err.code === "OPTIMISTIC_LOCK_CONFLICT",
    );

    const deleted = await repo.deleteById("team_alpha", "inv_prisma_1");
    assert.equal(deleted, true);
    assert.ok(calls.some((c) => c.startsWith("create:")));
    assert.ok(calls.some((c) => c.startsWith("findUnique:")));
    assert.ok(calls.some((c) => c.startsWith("findMany:")));
    assert.ok(calls.some((c) => c.startsWith("updateMany:")));
    assert.ok(calls.some((c) => c.startsWith("deleteMany:")));
  });

  it("executes full positive CRUD, capability token verification, approval workflow, idempotency, CloudEvents 1.0, and SSE", async () => {
    const service = new McpGatewayService({
      repository: new InMemoryMcpGatewayRepository(),
    });
    const deps: McpGatewayHandlerDeps = {
      service,
      authDeps: buildAuthDeps({ role: "ADMIN" }),
    };
    const token = makeSignedToken();

    // 1. POST create invocation
    const postRes = await handlePostMcpGateway(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          idempotencyKey: "idem_positive_0001",
          toolName: "document.read",
          args: { documentId: "doc_42", includeMetadata: true },
          capabilityToken: token,
          reason: "Legal due diligence review",
        }),
      }),
      deps,
    );
    assert.equal(postRes.status, 201);
    assert.equal(postRes.headers.get("cache-control"), "no-store");
    const postJson = await postRes.json();
    assert.equal(postJson.idempotentReplay, false);
    assert.equal(postJson.invocation.approvalStatus, "PENDING_APPROVAL");
    assert.equal(postJson.invocation.version, 1);
    assert.equal(postJson.event.specversion, "1.0");
    assert.equal(postJson.event.type, MCP_CLOUDEVENT_TYPE);
    assert.equal(
      verifyAuditChecksum(
        {
          teamId: postJson.invocation.teamId,
          idempotencyKey: postJson.invocation.idempotencyKey,
          toolName: postJson.invocation.toolName,
          capabilityTokenHash: postJson.invocation.capabilityTokenHash,
          approvalStatus: postJson.invocation.approvalStatus,
          status: postJson.invocation.status,
          version: postJson.invocation.version,
          payloadJson: postJson.invocation.payloadJson,
        },
        postJson.invocation.auditChecksum,
      ),
      true,
    );

    const invocationId = postJson.invocation.id as string;

    // 2. Idempotency replay
    const replayRes = await handlePostMcpGateway(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          idempotencyKey: "idem_positive_0001",
          toolName: "document.read",
          args: { documentId: "doc_42", includeMetadata: true },
          capabilityToken: token,
        }),
      }),
      deps,
    );
    assert.equal(replayRes.status, 200);
    const replayJson = await replayRes.json();
    assert.equal(replayJson.idempotentReplay, true);
    assert.equal(replayJson.invocation.id, invocationId);
    assert.equal(replayJson.event.data.action, "INVOCATION_REPLAYED");

    // 3. GET list (JSON)
    const getRes = await handleGetMcpGateway(
      new Request(`${BASE_URL}?teamId=team_alpha`, { method: "GET" }),
      deps,
    );
    assert.equal(getRes.status, 200);
    assert.equal(getRes.headers.get("cache-control"), "no-store");
    const getJson = await getRes.json();
    assert.equal(getJson.count, 1);
    assert.ok(Array.isArray(getJson.toolSchemas));
    assert.ok(getJson.toolSchemas.length >= 5);

    // 4. GET SSE via Accept: text/event-stream and ?stream=true
    const sseHeaderRes = await handleGetMcpGateway(
      new Request(`${BASE_URL}?teamId=team_alpha`, {
        method: "GET",
        headers: { accept: "text/event-stream" },
      }),
      deps,
    );
    assert.equal(sseHeaderRes.status, 200);
    assert.equal(
      sseHeaderRes.headers.get("content-type"),
      "text/event-stream; charset=utf-8",
    );
    assert.equal(sseHeaderRes.headers.get("cache-control"), "no-store");
    const sseBody = await sseHeaderRes.text();
    assert.ok(sseBody.includes("event: progress"));
    assert.ok(sseBody.includes("event: complete"));

    const sseQueryRes = await handleGetMcpGateway(
      new Request(`${BASE_URL}?teamId=team_alpha&stream=true`, {
        method: "GET",
      }),
      deps,
    );
    assert.equal(sseQueryRes.status, 200);
    assert.equal(
      sseQueryRes.headers.get("content-type"),
      "text/event-stream; charset=utf-8",
    );

    // 5. PATCH PENDING_APPROVAL -> APPROVED -> EXECUTED
    const approveRes = await handlePatchMcpGateway(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          id: invocationId,
          expectedVersion: 1,
          action: "APPROVE",
          reviewerNote: "Approved by team admin",
        }),
      }),
      deps,
    );
    assert.equal(approveRes.status, 200);
    const approveJson = await approveRes.json();
    assert.equal(approveJson.invocation.approvalStatus, "APPROVED");
    assert.equal(approveJson.invocation.version, 2);
    assert.equal(approveJson.event.type, MCP_CLOUDEVENT_TYPE);

    const execRes = await handlePatchMcpGateway(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          id: invocationId,
          expectedVersion: 2,
          action: "EXECUTE",
        }),
      }),
      deps,
    );
    assert.equal(execRes.status, 200);
    const execJson = await execRes.json();
    assert.equal(execJson.invocation.approvalStatus, "EXECUTED");
    assert.equal(execJson.invocation.version, 3);
    assert.equal(execJson.event.data.action, "INVOCATION_EXECUTED");

    // 6. DELETE invocation
    const deleteRes = await handleDeleteMcpGateway(
      new Request(
        `${BASE_URL}?teamId=team_alpha&id=${encodeURIComponent(invocationId)}&expectedVersion=3`,
        { method: "DELETE" },
      ),
      deps,
    );
    assert.equal(deleteRes.status, 200);
    const deleteJson = await deleteRes.json();
    assert.equal(deleteJson.deletedId, invocationId);
    assert.equal(deleteJson.event.type, MCP_CLOUDEVENT_TYPE);
  });

  it("rejects invalid Zod schemas and strict tool arguments with 400", async () => {
    const service = new McpGatewayService({
      repository: new InMemoryMcpGatewayRepository(),
    });
    const deps: McpGatewayHandlerDeps = {
      service,
      authDeps: buildAuthDeps({ role: "ADMIN" }),
    };

    // Unknown extra property in tool args
    const badArgsRes = await handlePostMcpGateway(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          idempotencyKey: "idem_bad_args_01",
          toolName: "document.read",
          args: { documentId: "doc_1", unexpectedField: true },
          capabilityToken: makeSignedToken(),
        }),
      }),
      deps,
    );
    assert.equal(badArgsRes.status, 400);
    const badArgsJson = await badArgsRes.json();
    assert.equal(badArgsJson.error.code, "VALIDATION_ERROR");

    // Malformed JSON
    const malformedRes = await handlePostMcpGateway(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not-valid-json",
      }),
      deps,
    );
    assert.equal(malformedRes.status, 400);
  });

  it("enforces 401 unauthenticated, 403 spoofed headers, 403 RBAC, and 403 invalid capability token", async () => {
    const service = new McpGatewayService({
      repository: new InMemoryMcpGatewayRepository(),
    });

    // 401 unauthenticated
    const unauthRes = await handleGetMcpGateway(
      new Request(`${BASE_URL}?teamId=team_alpha`, { method: "GET" }),
      {
        service,
        authDeps: buildAuthDeps({ userId: null }),
      },
    );
    assert.equal(unauthRes.status, 401);

    // 403 spoofed x-tenant-id / x-actor-roles header
    const spoofedRes = await handleGetMcpGateway(
      new Request(`${BASE_URL}?teamId=team_alpha`, {
        method: "GET",
        headers: { "x-tenant-id": "team_evil", "x-actor-roles": "ADMIN" },
      }),
      {
        service,
        authDeps: buildAuthDeps({ role: "ADMIN" }),
      },
    );
    assert.equal(spoofedRes.status, 403);
    const spoofedJson = await spoofedRes.json();
    assert.equal(spoofedJson.error.code, "SPOOFED_AUTH_HEADER_REJECTED");

    // 403 RBAC: MEMBER cannot approve/execute (PATCH) or delete (DELETE)
    const memberPatchRes = await handlePatchMcpGateway(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          id: "inv_any",
          expectedVersion: 1,
          action: "APPROVE",
        }),
      }),
      {
        service,
        authDeps: buildAuthDeps({ role: "MEMBER" }),
      },
    );
    assert.equal(memberPatchRes.status, 403);
    const memberPatchJson = await memberPatchRes.json();
    assert.equal(memberPatchJson.error.code, "INSUFFICIENT_ROLE");

    // 403 invalid capability token (tampered signature / cross-tenant)
    const wrongTeamToken = makeSignedToken({ teamId: "team_beta" });
    const badCapRes = await handlePostMcpGateway(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          idempotencyKey: "idem_bad_cap_001",
          toolName: "document.read",
          args: { documentId: "doc_99" },
          capabilityToken: wrongTeamToken,
        }),
      }),
      {
        service,
        authDeps: buildAuthDeps({ role: "ADMIN" }),
      },
    );
    assert.equal(badCapRes.status, 403);
    const badCapJson = await badCapRes.json();
    assert.equal(badCapJson.error.code, "INVALID_CAPABILITY_TOKEN");
  });

  it("enforces 404 not found and 409 optimistic lock & invalid state transition", async () => {
    const service = new McpGatewayService({
      repository: new InMemoryMcpGatewayRepository(),
    });
    const deps: McpGatewayHandlerDeps = {
      service,
      authDeps: buildAuthDeps({ role: "ADMIN" }),
    };

    // 404 on missing invocation
    const notFoundRes = await handlePatchMcpGateway(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          id: "inv_does_not_exist",
          expectedVersion: 1,
          action: "APPROVE",
        }),
      }),
      deps,
    );
    assert.equal(notFoundRes.status, 404);

    // Create invocation
    const createRes = await handlePostMcpGateway(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          idempotencyKey: "idem_conflict_001",
          toolName: "document.read",
          args: { documentId: "doc_77" },
          capabilityToken: makeSignedToken(),
        }),
      }),
      deps,
    );
    const created = await createRes.json();
    const id = created.invocation.id as string;

    // 409 invalid state transition (cannot EXECUTE before APPROVE)
    const invalidTransitionRes = await handlePatchMcpGateway(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          id,
          expectedVersion: 1,
          action: "EXECUTE",
        }),
      }),
      deps,
    );
    assert.equal(invalidTransitionRes.status, 409);
    const invalidTransitionJson = await invalidTransitionRes.json();
    assert.equal(
      invalidTransitionJson.error.code,
      "INVALID_APPROVAL_TRANSITION",
    );

    // 409 optimistic locking mismatch
    const lockConflictRes = await handlePatchMcpGateway(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          id,
          expectedVersion: 99,
          action: "APPROVE",
        }),
      }),
      deps,
    );
    assert.equal(lockConflictRes.status, 409);
    const lockConflictJson = await lockConflictRes.json();
    assert.equal(lockConflictJson.error.code, "OPTIMISTIC_LOCK_CONFLICT");
  });

  it("enforces 429 per-tenant rate limiting, 503 circuit breaker, and fails closed when env signing secret is missing", async () => {
    // 429 rate limiter
    const tightRateService = new McpGatewayService({
      repository: new InMemoryMcpGatewayRepository(),
      rateLimiter: new TenantTokenBucketRateLimiter(1, 0.001),
    });
    const rateDeps: McpGatewayHandlerDeps = {
      service: tightRateService,
      authDeps: buildAuthDeps({ role: "ADMIN" }),
    };

    const firstGet = await handleGetMcpGateway(
      new Request(`${BASE_URL}?teamId=team_alpha`, { method: "GET" }),
      rateDeps,
    );
    assert.equal(firstGet.status, 200);

    const secondGet = await handleGetMcpGateway(
      new Request(`${BASE_URL}?teamId=team_alpha`, { method: "GET" }),
      rateDeps,
    );
    assert.equal(secondGet.status, 429);
    assert.ok(Number(secondGet.headers.get("retry-after")) >= 1);

    // 503 circuit breaker
    const breakerService = new McpGatewayService({
      repository: new InMemoryMcpGatewayRepository(),
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(2, 30_000, 15_000),
    });
    breakerService.recordDependencyFailure("team_alpha");
    breakerService.recordDependencyFailure("team_alpha");

    const breakerRes = await handleGetMcpGateway(
      new Request(`${BASE_URL}?teamId=team_alpha`, { method: "GET" }),
      {
        service: breakerService,
        authDeps: buildAuthDeps({ role: "ADMIN" }),
      },
    );
    assert.equal(breakerRes.status, 503);
    const breakerJson = await breakerRes.json();
    assert.equal(breakerJson.error.code, "CIRCUIT_BREAKER_OPEN");

    // Missing env signing secret (zero hardcoded fallback secrets)
    const validTokenBeforeClear = makeSignedToken();
    delete process.env.DOCUSEND_MCP_SIGNING_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;

    const missingSecretService = new McpGatewayService({
      repository: new InMemoryMcpGatewayRepository(),
    });
    const missingSecretRes = await handlePostMcpGateway(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          idempotencyKey: "idem_no_secret_01",
          toolName: "document.read",
          args: { documentId: "doc_1" },
          capabilityToken: validTokenBeforeClear,
        }),
      }),
      {
        service: missingSecretService,
        authDeps: buildAuthDeps({ role: "ADMIN" }),
      },
    );
    assert.equal(missingSecretRes.status, 500);
    const missingSecretJson = await missingSecretRes.json();
    assert.equal(missingSecretJson.error.code, "ENV_CONFIG_ERROR");
  });
});
