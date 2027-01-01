import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  handleDelete,
  handleGet,
  handlePatch,
  handlePost,
} from "@/app/api/v2/docusend_papermaker/nl-ai-execution/handlers";
import { hashToken } from "@/lib/api/auth/token";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  InMemoryNlAiExecutionRepository,
  NlAiExecutionService,
  PrismaNlAiExecutionRepository,
  signExecutionPlan,
} from "@/lib/nl-ai-execution";

const TEST_SECRET = "r35-f80-nl-ai-execution-test-secret-key-2026";
const RAW_TOKEN = "docusend_tok_f80_admin_secret_445566";

function makeAuthDeps(
  role: "ADMIN" | "MANAGER" | "MEMBER" = "ADMIN",
): Partial<AuthDependencies> {
  return {
    getSessionUserId: async () => null,
    findRestrictedToken: async (hash: string) =>
      hash === hashToken(RAW_TOKEN)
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

describe("R35-F80 Autonomous Natural-Language AI Execution", () => {
  it("wires live PrismaNlAiExecutionRepository directly to prisma delegates", async () => {
    let created = 0;
    let deleted = 0;
    const mockPrisma = {
      nlAiExecutionPlan: {
        findFirst: async () => null,
        findMany: async () => [],
        create: async ({ data }: Record<string, unknown>) => {
          created++;
          return {
            ...(data as Record<string, unknown>),
            createdAt: new Date("2026-12-19T00:00:00Z"),
            updatedAt: new Date("2026-12-19T00:00:00Z"),
          };
        },
        updateMany: async () => ({ count: 1 }),
        deleteMany: async () => {
          deleted++;
          return { count: 1 };
        },
      },
      nlAiExecutionUsageEvent: {
        create: async ({ data }: Record<string, unknown>) => ({
          ...(data as Record<string, unknown>),
          createdAt: new Date("2026-12-19T00:00:00Z"),
        }),
        findMany: async () => [],
        deleteMany: async () => ({ count: 1 }),
      },
    };

    const service = new NlAiExecutionService({
      repository: new PrismaNlAiExecutionRepository(mockPrisma),
      explicitSecret: TEST_SECRET,
    });
    const res = await service.createPlan({
      teamId: "team_alpha",
      actorId: "user_admin",
      input: {
        promptText: "Build Series A VDR with NDA and watermarked links",
        steps: [
          {
            id: "s1",
            tool: "provision_vdr_room",
            mode: "DETERMINISTIC",
            dependsOn: [],
            requiresExternalInvite: false,
          },
        ],
        strictVdrAclScope: true,
        dynamicWatermarkEnforced: true,
        noUnapprovedExternalInvite: true,
      },
    });
    assert.equal(created, 1);
    assert.equal(res.cloudEvent.specversion, "1.0");
    await service.deletePlan({ teamId: "team_alpha", id: res.plan.id });
    assert.equal(deleted, 1);
  });

  it("fails closed with EnvConfigError when no signing secret env var is configured", () => {
    const prev = {
      NL_AI_EXECUTION_SECRET: process.env.NL_AI_EXECUTION_SECRET,
      DOCUSEND_SIGNING_SECRET: process.env.DOCUSEND_SIGNING_SECRET,
      NEXTAUTH_SECRET: process.env.NEXTAUTH_SECRET,
    };
    delete process.env.NL_AI_EXECUTION_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;
    try {
      assert.throws(
        () =>
          signExecutionPlan({
            teamId: "team_alpha",
            planId: "p1",
            status: "APPROVED",
            stepIds: ["s1"],
            version: 1,
          }),
        EnvConfigError,
      );
    } finally {
      Object.assign(process.env, prev);
    }
  });

  it("enforces real auth (401/403), rejects DAG cycles (400), enforces HITL approval gate (403), SSE stream, 1-click freeze, 409 lock, and cascading delete", async () => {
    const repo = new InMemoryNlAiExecutionRepository();
    const service = new NlAiExecutionService({
      repository: repo,
      explicitSecret: TEST_SECRET,
    });
    const authDeps = makeAuthDeps("ADMIN");

    // 401 unauthenticated
    const unauth = await handleGet(
      new Request(
        "https://app.test/api/v2/docusend_papermaker/nl-ai-execution?teamId=team_alpha",
      ),
      { service, authDeps },
    );
    assert.equal(unauth.status, 401);

    // 403 spoofed header
    const spoof = await handleGet(
      new Request(
        "https://app.test/api/v2/docusend_papermaker/nl-ai-execution?teamId=team_alpha",
        {
          headers: { "x-tenant-id": "team_alpha", "x-actor-id": "evil" },
        },
      ),
      { service, authDeps },
    );
    assert.equal(spoof.status, 403);

    // 400 cyclic execution DAG rejected
    const cycleRes = await handlePost(
      new Request(
        "https://app.test/api/v2/docusend_papermaker/nl-ai-execution?teamId=team_alpha",
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${RAW_TOKEN}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            promptText: "Cyclic steps should fail",
            steps: [
              {
                id: "a",
                tool: "provision_vdr_room",
                mode: "DETERMINISTIC",
                dependsOn: ["b"],
              },
              {
                id: "b",
                tool: "mint_tracked_link",
                mode: "DETERMINISTIC",
                dependsOn: ["a"],
              },
            ],
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(cycleRes.status, 400);

    // 201 create plan requiring HITL approval
    const createReq = () =>
      new Request(
        "https://app.test/api/v2/docusend_papermaker/nl-ai-execution?teamId=team_alpha",
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${RAW_TOKEN}`,
            "content-type": "application/json",
            "idempotency-key": "idem-f80-001",
          },
          body: JSON.stringify({
            promptText:
              "Build Series A VDR, gate behind NDA, and invite Sequoia partners",
            steps: [
              {
                id: "step_room",
                tool: "provision_vdr_room",
                mode: "DETERMINISTIC",
                dependsOn: [],
                requiresExternalInvite: false,
              },
              {
                id: "step_invite",
                tool: "mint_tracked_link",
                mode: "AGENTIC",
                dependsOn: ["step_room"],
                requiresExternalInvite: true,
              },
            ],
          }),
        },
      );

    const r1 = await handlePost(createReq(), { service, authDeps });
    assert.equal(r1.status, 201);
    const b1 = await r1.json();
    assert.equal(b1.plan.status, "AWAITING_HITL_APPROVAL");
    assert.deepEqual(b1.executionOrder, ["step_room", "step_invite"]);

    // Idempotent replay -> 200
    const r2 = await handlePost(createReq(), { service, authDeps });
    assert.equal(r2.status, 200);
    assert.equal((await r2.json()).deduplicated, true);

    // Executing before HITL approval -> 403
    const earlyExec = await handlePatch(
      new Request(
        "https://app.test/api/v2/docusend_papermaker/nl-ai-execution?teamId=team_alpha",
        {
          method: "PATCH",
          headers: {
            authorization: `Bearer ${RAW_TOKEN}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            id: b1.plan.id,
            expectedVersion: 1,
            action: "EXECUTE_PLAN",
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(earlyExec.status, 403);

    // Approve HITL -> v2
    const approveRes = await handlePatch(
      new Request(
        "https://app.test/api/v2/docusend_papermaker/nl-ai-execution?teamId=team_alpha",
        {
          method: "PATCH",
          headers: {
            authorization: `Bearer ${RAW_TOKEN}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            id: b1.plan.id,
            expectedVersion: 1,
            action: "APPROVE_HITL",
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(approveRes.status, 200);
    assert.equal((await approveRes.json()).plan.status, "APPROVED");

    // Stale expectedVersion -> 409
    const stale = await handlePatch(
      new Request(
        "https://app.test/api/v2/docusend_papermaker/nl-ai-execution?teamId=team_alpha",
        {
          method: "PATCH",
          headers: {
            authorization: `Bearer ${RAW_TOKEN}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            id: b1.plan.id,
            expectedVersion: 1,
            action: "EXECUTE_PLAN",
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(stale.status, 409);

    // Execute after HITL approval -> v3
    const execOk = await handlePatch(
      new Request(
        "https://app.test/api/v2/docusend_papermaker/nl-ai-execution?teamId=team_alpha",
        {
          method: "PATCH",
          headers: {
            authorization: `Bearer ${RAW_TOKEN}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            id: b1.plan.id,
            expectedVersion: 2,
            action: "EXECUTE_PLAN",
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(execOk.status, 200);
    assert.equal((await execOk.json()).plan.status, "EXECUTED");

    // SSE stream output
    const sse = await handleGet(
      new Request(
        "https://app.test/api/v2/docusend_papermaker/nl-ai-execution?teamId=team_alpha&format=sse",
        {
          headers: { authorization: `Bearer ${RAW_TOKEN}` },
        },
      ),
      { service, authDeps },
    );
    assert.equal(sse.status, 200);
    assert.ok(sse.headers.get("content-type")?.includes("text/event-stream"));
    const sseBody = await sse.text();
    assert.ok(sseBody.includes("event: nl.execution.snapshot"));

    // 1-click freeze -> v4
    const freezeRes = await handlePatch(
      new Request(
        "https://app.test/api/v2/docusend_papermaker/nl-ai-execution?teamId=team_alpha",
        {
          method: "PATCH",
          headers: {
            authorization: `Bearer ${RAW_TOKEN}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            id: b1.plan.id,
            expectedVersion: 3,
            action: "FREEZE_REVOKE",
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(freezeRes.status, 200);
    assert.equal((await freezeRes.json()).plan.status, "FROZEN");

    // Cascading delete prevents resurrection
    const del = await handleDelete(
      new Request(
        `https://app.test/api/v2/docusend_papermaker/nl-ai-execution?teamId=team_alpha&id=${b1.plan.id}`,
        { method: "DELETE", headers: { authorization: `Bearer ${RAW_TOKEN}` } },
      ),
      { service, authDeps },
    );
    assert.equal(del.status, 200);
    assert.equal(await repo.findById("team_alpha", b1.plan.id), null);
    assert.equal((await repo.listUsageEvents("team_alpha")).length, 0);
  });

  it("enforces per-tenant 429 rate limit and 503 circuit breaker isolation", async () => {
    const service = new NlAiExecutionService({
      repository: new InMemoryNlAiExecutionRepository(),
      explicitSecret: TEST_SECRET,
      rateLimitCapacity: 1,
      rateLimitRefillPerSec: 0,
    });
    const authDeps = makeAuthDeps("ADMIN");
    const req = () =>
      new Request(
        "https://app.test/api/v2/docusend_papermaker/nl-ai-execution?teamId=team_alpha",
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
