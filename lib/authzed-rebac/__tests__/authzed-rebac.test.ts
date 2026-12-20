import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { hashToken } from "@/lib/api/auth/token";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  AUTHZED_CLOUDEVENT_TYPE,
  AuthzedRebacService,
  PrismaAuthzedRebacRepository,
  verifyIncidentAuditChecksum,
  type AuthzedCloudEvent,
  type AuthzedPrismaLike,
} from "@/lib/authzed-rebac";
import { createAuthzedRebacHandlers } from "@/app/api/v2/docusend_papermaker/authzed-rebac/handlers";

interface StoredIncident {
  id: string;
  teamId: string;
  idempotencyKey: string;
  zedToken: string;
  objectType: string;
  objectId: string;
  subjectId: string;
  relation: string;
  isolationDecision: string;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

interface StoredOutbox {
  id: string;
  incidentId: string;
  teamId: string;
  eventType: string;
  payloadJson: Record<string, unknown>;
  deliveredAt: Date | null;
  createdAt: Date;
}

function createMockAuthDeps(
  tokens: Array<{
    rawToken: string;
    teamId: string;
    userId: string;
    role?: string;
    status?: string;
    blockedAt?: Date | null;
    expires?: Date | null;
  }> = [],
  sessionUserId: string | null = null,
): AuthDependencies {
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

  for (const entry of tokens) {
    tokenMap.set(hashToken(entry.rawToken), {
      teamId: entry.teamId,
      userId: entry.userId,
      subjectType: "USER",
      mode: "READ_WRITE",
      expires: entry.expires ?? null,
    });
    membershipMap.set(`${entry.userId}:${entry.teamId}`, {
      role: entry.role ?? "ADMIN",
      status: entry.status ?? "ACTIVE",
      blockedAt: entry.blockedAt ?? null,
    });
  }

  return {
    getSessionUserId: async () => sessionUserId,
    findRestrictedToken: async (hashedToken: string) =>
      tokenMap.get(hashedToken) ?? null,
    findUserTeamMembership: async (userId: string, teamId: string) =>
      membershipMap.get(`${userId}:${teamId}`) ?? null,
  };
}

function bearerHeaders(token: string, extra?: Record<string, string>) {
  return {
    authorization: `Bearer ${token}`,
    ...(extra ?? {}),
  };
}

function createMockPrismaClient(options?: { failTeamIds?: Set<string> }): {
  prisma: AuthzedPrismaLike;
  incidents: Map<string, StoredIncident>;
  outbox: Map<string, StoredOutbox>;
} {
  const incidents = new Map<string, StoredIncident>();
  const outbox = new Map<string, StoredOutbox>();
  let seq = 1;

  const maybeFail = (teamId?: string) => {
    if (teamId && options?.failTeamIds?.has(teamId)) {
      throw new Error(`Simulated Prisma outage for tenant ${teamId}`);
    }
  };

  const attachOutbox = (row: StoredIncident): Record<string, unknown> => ({
    ...row,
    outboxEvents: Array.from(outbox.values())
      .filter((e) => e.incidentId === row.id && e.teamId === row.teamId)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()),
  });

  const prisma: AuthzedPrismaLike = {
    authzedReliabilityIncident: {
      async create(args: Record<string, unknown>) {
        const data = args.data as Record<string, unknown>;
        const teamId = String(data.teamId);
        maybeFail(teamId);
        const idempotencyKey = String(data.idempotencyKey);
        for (const existing of incidents.values()) {
          if (
            existing.teamId === teamId &&
            existing.idempotencyKey === idempotencyKey
          ) {
            throw new Error(
              "Unique constraint failed on uq_f09_team_idempotency",
            );
          }
        }
        const now = new Date();
        const row: StoredIncident = {
          id: `inc_${seq++}`,
          teamId,
          idempotencyKey,
          zedToken: String(data.zedToken),
          objectType: String(data.objectType),
          objectId: String(data.objectId),
          subjectId: String(data.subjectId),
          relation: String(data.relation),
          isolationDecision: String(data.isolationDecision),
          status: String(data.status ?? "VERIFIED"),
          version: Number(data.version ?? 1),
          auditChecksum: String(data.auditChecksum),
          payloadJson: (data.payloadJson as Record<string, unknown>) ?? {},
          createdByUserId: String(data.createdByUserId),
          createdAt: now,
          updatedAt: now,
        };
        incidents.set(row.id, row);
        return { ...row };
      },

      async findFirst(args: Record<string, unknown>) {
        const where = (args.where ?? {}) as Record<string, unknown>;
        const teamId = where.teamId ? String(where.teamId) : undefined;
        maybeFail(teamId);
        for (const row of incidents.values()) {
          if (where.id && row.id !== where.id) continue;
          if (teamId && row.teamId !== teamId) continue;
          return args.include ? attachOutbox(row) : { ...row };
        }
        return null;
      },

      async findUnique(args: Record<string, unknown>) {
        const where = (args.where ?? {}) as Record<string, unknown>;
        const compound = where.teamId_idempotencyKey as
          { teamId: string; idempotencyKey: string } | undefined;
        if (compound) {
          maybeFail(compound.teamId);
          for (const row of incidents.values()) {
            if (
              row.teamId === compound.teamId &&
              row.idempotencyKey === compound.idempotencyKey
            ) {
              return args.include ? attachOutbox(row) : { ...row };
            }
          }
        }
        return null;
      },

      async findMany(args: Record<string, unknown>) {
        const where = (args.where ?? {}) as Record<string, unknown>;
        const teamId = where.teamId ? String(where.teamId) : undefined;
        maybeFail(teamId);
        let rows = Array.from(incidents.values()).filter((row) => {
          if (teamId && row.teamId !== teamId) return false;
          if (where.status && row.status !== where.status) return false;
          if (where.objectType && row.objectType !== where.objectType) {
            return false;
          }
          if (where.subjectId && row.subjectId !== where.subjectId)
            return false;
          return true;
        });
        rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        const take = typeof args.take === "number" ? args.take : rows.length;
        rows = rows.slice(0, take);
        return rows.map((row) =>
          args.include ? attachOutbox(row) : { ...row },
        );
      },

      async updateMany(args: Record<string, unknown>) {
        const where = (args.where ?? {}) as Record<string, unknown>;
        const data = (args.data ?? {}) as Record<string, unknown>;
        const teamId = where.teamId ? String(where.teamId) : undefined;
        maybeFail(teamId);
        let count = 0;
        for (const row of incidents.values()) {
          if (where.id && row.id !== where.id) continue;
          if (teamId && row.teamId !== teamId) continue;
          if (
            where.version !== undefined &&
            row.version !== Number(where.version)
          ) {
            continue;
          }
          if (data.zedToken !== undefined) row.zedToken = String(data.zedToken);
          if (data.isolationDecision !== undefined) {
            row.isolationDecision = String(data.isolationDecision);
          }
          if (data.status !== undefined) row.status = String(data.status);
          if (data.auditChecksum !== undefined) {
            row.auditChecksum = String(data.auditChecksum);
          }
          if (data.payloadJson !== undefined) {
            row.payloadJson = data.payloadJson as Record<string, unknown>;
          }
          const versionSpec = data.version as
            { increment?: number } | undefined;
          if (versionSpec?.increment) {
            row.version += versionSpec.increment;
          }
          row.updatedAt = new Date();
          count += 1;
        }
        return { count };
      },

      async deleteMany(args: Record<string, unknown>) {
        const where = (args.where ?? {}) as Record<string, unknown>;
        const teamId = where.teamId ? String(where.teamId) : undefined;
        maybeFail(teamId);
        let count = 0;
        for (const [id, row] of incidents.entries()) {
          if (where.id && row.id !== where.id) continue;
          if (teamId && row.teamId !== teamId) continue;
          incidents.delete(id);
          count += 1;
        }
        return { count };
      },
    },

    authzedOutboxEvent: {
      async create(args: Record<string, unknown>) {
        const data = args.data as Record<string, unknown>;
        const teamId = String(data.teamId);
        maybeFail(teamId);
        const row: StoredOutbox = {
          id: `out_${seq++}`,
          incidentId: String(data.incidentId),
          teamId,
          eventType: String(data.eventType),
          payloadJson: (data.payloadJson as Record<string, unknown>) ?? {},
          deliveredAt: null,
          createdAt: new Date(),
        };
        outbox.set(row.id, row);
        return { ...row };
      },

      async findMany(args: Record<string, unknown>) {
        const where = (args.where ?? {}) as Record<string, unknown>;
        const teamId = where.teamId ? String(where.teamId) : undefined;
        maybeFail(teamId);
        let rows = Array.from(outbox.values()).filter((row) => {
          if (teamId && row.teamId !== teamId) return false;
          if (where.incidentId && row.incidentId !== where.incidentId) {
            return false;
          }
          if ("deliveredAt" in where && where.deliveredAt === null) {
            if (row.deliveredAt !== null) return false;
          }
          return true;
        });
        rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
        if (typeof args.take === "number") {
          rows = rows.slice(0, args.take);
        }
        return rows.map((row) => ({ ...row }));
      },

      async updateMany(args: Record<string, unknown>) {
        const where = (args.where ?? {}) as Record<string, unknown>;
        const data = (args.data ?? {}) as Record<string, unknown>;
        const teamId = where.teamId ? String(where.teamId) : undefined;
        maybeFail(teamId);
        const idFilter = (where.id as { in?: string[] } | undefined)?.in;
        let count = 0;
        for (const row of outbox.values()) {
          if (teamId && row.teamId !== teamId) continue;
          if (idFilter && !idFilter.includes(row.id)) continue;
          if ("deliveredAt" in where && where.deliveredAt === null) {
            if (row.deliveredAt !== null) continue;
          }
          row.deliveredAt = (data.deliveredAt as Date) ?? new Date();
          count += 1;
        }
        return { count };
      },

      async deleteMany(args: Record<string, unknown>) {
        const where = (args.where ?? {}) as Record<string, unknown>;
        const teamId = where.teamId ? String(where.teamId) : undefined;
        maybeFail(teamId);
        let count = 0;
        for (const [id, row] of outbox.entries()) {
          if (teamId && row.teamId !== teamId) continue;
          if (where.incidentId && row.incidentId !== where.incidentId) continue;
          outbox.delete(id);
          count += 1;
        }
        return { count };
      },

      async count(args: Record<string, unknown>) {
        const rows = await prisma.authzedOutboxEvent.findMany(args);
        return rows.length;
      },
    },

    async $transaction<T>(fn: (tx: AuthzedPrismaLike) => Promise<T>) {
      return fn(prisma);
    },
  };

  return { prisma, incidents, outbox };
}

function makeRequest(
  method: string,
  path: string,
  options?: {
    headers?: Record<string, string>;
    body?: unknown;
  },
): Request {
  const headers: Record<string, string> = {
    ...(options?.body !== undefined
      ? { "content-type": "application/json" }
      : {}),
    ...(options?.headers ?? {}),
  };
  return new Request(`https://app.docusend.test${path}`, {
    method,
    headers,
    body:
      options?.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
}

describe("R35-F09 Authzed ReBAC & Tenant Isolation", () => {
  const originalEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    originalEnv.DOCUSEND_AUTHZED_SIGNING_SECRET =
      process.env.DOCUSEND_AUTHZED_SIGNING_SECRET;
    originalEnv.DOCUSEND_SIGNING_SECRET = process.env.DOCUSEND_SIGNING_SECRET;
    originalEnv.NEXTAUTH_SECRET = process.env.NEXTAUTH_SECRET;
    process.env.DOCUSEND_AUTHZED_SIGNING_SECRET =
      "test-authzed-rebac-signing-secret-32chars";
  });

  afterEach(() => {
    for (const [key, val] of Object.entries(originalEnv)) {
      if (val === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = val;
      }
    }
  });

  it("executes full CRUD, idempotent replay, outbox replay, CloudEvents 1.0, and cascade delete via PrismaAuthzedRebacRepository", async () => {
    const { prisma, incidents, outbox } = createMockPrismaClient();
    const repository = new PrismaAuthzedRebacRepository(prisma);
    const dispatched: AuthzedCloudEvent[] = [];
    const service = new AuthzedRebacService({
      repository,
      dispatcher: (ev) => {
        dispatched.push(ev);
      },
    });
    const handlers = createAuthzedRebacHandlers({
      service,
      authDeps: createMockAuthDeps([
        {
          rawToken: "tok-alpha",
          teamId: "team_alpha",
          userId: "user_alpha",
          role: "ADMIN",
        },
      ]),
    });
    const authHeaders = bearerHeaders("tok-alpha");

    // 1. POST create (201)
    const createRes = await handlers.POST(
      makeRequest("POST", "/api/v2/docusend_papermaker/authzed-rebac", {
        headers: authHeaders,
        body: {
          teamId: "team_alpha",
          idempotencyKey: "idem-alpha-001",
          zedToken: "zed_1001",
          objectType: "document",
          objectId: "tenant:team_alpha:doc_42",
          subjectId: "tenant:team_alpha:user_alpha",
          relation: "view",
          isolationDecision: "ALLOW",
          payloadJson: { region: "us-east-1" },
        },
      }),
    );
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("cache-control"), "no-store");
    const createJson = (await createRes.json()) as {
      data: StoredIncident & { outboxEvents: StoredOutbox[] };
      idempotentReplay: boolean;
      cloudEvent: AuthzedCloudEvent;
    };
    assert.equal(createJson.idempotentReplay, false);
    assert.equal(createJson.data.version, 1);
    assert.equal(createJson.data.status, "VERIFIED");
    assert.equal(createJson.data.outboxEvents.length, 1);
    assert.equal(createJson.cloudEvent.specversion, "1.0");
    assert.equal(createJson.cloudEvent.type, AUTHZED_CLOUDEVENT_TYPE);
    assert.equal(createJson.cloudEvent.datacontenttype, "application/json");
    assert.equal(
      verifyIncidentAuditChecksum(
        {
          teamId: createJson.data.teamId,
          idempotencyKey: createJson.data.idempotencyKey,
          zedToken: createJson.data.zedToken,
          objectType: createJson.data.objectType,
          objectId: createJson.data.objectId,
          subjectId: createJson.data.subjectId,
          relation: createJson.data.relation,
          isolationDecision: createJson.data.isolationDecision,
          status: createJson.data.status,
          version: createJson.data.version,
          payloadJson: createJson.data.payloadJson,
        },
        createJson.data.auditChecksum,
      ),
      true,
    );

    // 2. Idempotent POST replay (200)
    const replayCreateRes = await handlers.POST(
      makeRequest("POST", "/api/v2/docusend_papermaker/authzed-rebac", {
        headers: authHeaders,
        body: {
          teamId: "team_alpha",
          idempotencyKey: "idem-alpha-001",
          zedToken: "zed_1001",
          objectType: "document",
          objectId: "tenant:team_alpha:doc_42",
          subjectId: "tenant:team_alpha:user_alpha",
          relation: "view",
        },
      }),
    );
    assert.equal(replayCreateRes.status, 200);
    const replayCreateJson = (await replayCreateRes.json()) as {
      data: StoredIncident;
      idempotentReplay: boolean;
    };
    assert.equal(replayCreateJson.idempotentReplay, true);
    assert.equal(replayCreateJson.data.id, createJson.data.id);

    // 3. GET list (200)
    const listRes = await handlers.GET(
      makeRequest(
        "GET",
        "/api/v2/docusend_papermaker/authzed-rebac?teamId=team_alpha",
        { headers: authHeaders },
      ),
    );
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as { data: StoredIncident[] };
    assert.equal(listJson.data.length, 1);

    // 4. PATCH optimistic lock update (200)
    const patchRes = await handlers.PATCH(
      makeRequest("PATCH", "/api/v2/docusend_papermaker/authzed-rebac", {
        headers: authHeaders,
        body: {
          id: createJson.data.id,
          teamId: "team_alpha",
          expectedVersion: 1,
          zedToken: "zed_1002",
          status: "MITIGATED",
        },
      }),
    );
    assert.equal(patchRes.status, 200);
    const patchJson = (await patchRes.json()) as {
      data: StoredIncident & { outboxEvents: StoredOutbox[] };
      cloudEvent: AuthzedCloudEvent;
    };
    assert.equal(patchJson.data.version, 2);
    assert.equal(patchJson.data.status, "MITIGATED");
    assert.equal(patchJson.data.outboxEvents.length, 2);
    assert.equal(patchJson.cloudEvent.type, AUTHZED_CLOUDEVENT_TYPE);

    // 5. Outbox replay (200)
    const outboxRes = await handlers.POST(
      makeRequest("POST", "/api/v2/docusend_papermaker/authzed-rebac", {
        headers: authHeaders,
        body: {
          action: "replay_outbox",
          teamId: "team_alpha",
        },
      }),
    );
    assert.equal(outboxRes.status, 200);
    const outboxJson = (await outboxRes.json()) as {
      data: { replayedCount: number; events: AuthzedCloudEvent[] };
    };
    assert.equal(outboxJson.data.replayedCount, 2);
    assert.equal(dispatched.length, 2);
    assert.equal(outboxJson.data.events[0].specversion, "1.0");
    assert.equal(outboxJson.data.events[0].type, AUTHZED_CLOUDEVENT_TYPE);

    // Second replay finds 0 pending events
    const secondOutboxRes = await handlers.POST(
      makeRequest("POST", "/api/v2/docusend_papermaker/authzed-rebac", {
        headers: authHeaders,
        body: { action: "replay_outbox", teamId: "team_alpha" },
      }),
    );
    const secondOutboxJson = (await secondOutboxRes.json()) as {
      data: { replayedCount: number };
    };
    assert.equal(secondOutboxJson.data.replayedCount, 0);

    // 6. DELETE cascade (200) removes incident and child outbox rows
    const deleteRes = await handlers.DELETE(
      makeRequest(
        "DELETE",
        `/api/v2/docusend_papermaker/authzed-rebac?id=${createJson.data.id}&teamId=team_alpha`,
        { headers: authHeaders },
      ),
    );
    assert.equal(deleteRes.status, 200);
    const deleteJson = (await deleteRes.json()) as {
      data: { deleted: boolean; deletedOutboxCount: number };
    };
    assert.equal(deleteJson.data.deleted, true);
    assert.equal(deleteJson.data.deletedOutboxCount, 2);
    assert.equal(incidents.size, 0);
    assert.equal(outbox.size, 0);
  });

  it("streams SSE progress and CloudEvent frames when Accept: text/event-stream is sent", async () => {
    const { prisma } = createMockPrismaClient();
    const service = new AuthzedRebacService({
      repository: new PrismaAuthzedRebacRepository(prisma),
    });
    const handlers = createAuthzedRebacHandlers({
      service,
      authDeps: createMockAuthDeps([
        {
          rawToken: "tok-sse",
          teamId: "team_sse",
          userId: "user_sse",
          role: "ADMIN",
        },
      ]),
    });

    const sseRes = await handlers.POST(
      makeRequest(
        "POST",
        "/api/v2/docusend_papermaker/authzed-rebac?stream=sse",
        {
          headers: bearerHeaders("tok-sse", {
            accept: "text/event-stream",
          }),
          body: {
            teamId: "team_sse",
            idempotencyKey: "idem-sse-001",
            zedToken: "zed_500",
            objectType: "dataroom",
            objectId: "tenant:team_sse:room_9",
            subjectId: "tenant:team_sse:user_sse",
            relation: "admin",
          },
        },
      ),
    );
    assert.equal(sseRes.status, 201);
    assert.match(
      sseRes.headers.get("content-type") ?? "",
      /text\/event-stream/i,
    );
    const sseBody = await sseRes.text();
    assert.match(sseBody, /event: progress/);
    assert.match(sseBody, /event: cloudevent/);
    assert.match(sseBody, new RegExp(AUTHZED_CLOUDEVENT_TYPE));
    assert.match(sseBody, /event: complete/);
  });

  it("returns 400 on Zod validation errors, 401 when unauthenticated, and 403 on cross-tenant violations", async () => {
    const { prisma } = createMockPrismaClient();
    const service = new AuthzedRebacService({
      repository: new PrismaAuthzedRebacRepository(prisma),
    });
    const handlers = createAuthzedRebacHandlers({
      service,
      authDeps: createMockAuthDeps([
        {
          rawToken: "tok-a",
          teamId: "team_a",
          userId: "u1",
          role: "ADMIN",
        },
      ]),
    });

    // 401 unauthenticated
    const unauthRes = await handlers.GET(
      makeRequest(
        "GET",
        "/api/v2/docusend_papermaker/authzed-rebac?teamId=team_a",
      ),
    );
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    // 400 Zod validation failure
    const badZodRes = await handlers.POST(
      makeRequest("POST", "/api/v2/docusend_papermaker/authzed-rebac", {
        headers: bearerHeaders("tok-a"),
        body: {
          teamId: "team_a",
          idempotencyKey: "x",
          zedToken: "!",
          objectType: "INVALID TYPE",
          objectId: "",
          subjectId: "",
          relation: "BAD RELATION",
        },
      }),
    );
    assert.equal(badZodRes.status, 400);

    // 403 cross-tenant teamId mismatch
    const crossTeamRes = await handlers.GET(
      makeRequest(
        "GET",
        "/api/v2/docusend_papermaker/authzed-rebac?teamId=team_b",
        { headers: bearerHeaders("tok-a") },
      ),
    );
    assert.equal(crossTeamRes.status, 403);
    assert.equal(crossTeamRes.headers.get("cache-control"), "no-store");

    // 403 embedded foreign tenant objectId
    const crossObjectRes = await handlers.POST(
      makeRequest("POST", "/api/v2/docusend_papermaker/authzed-rebac", {
        headers: bearerHeaders("tok-a"),
        body: {
          teamId: "team_a",
          idempotencyKey: "idem-cross-obj-1",
          zedToken: "zed_100",
          objectType: "document",
          objectId: "tenant:team_b:secret_doc",
          subjectId: "tenant:team_a:u1",
          relation: "view",
        },
      }),
    );
    assert.equal(crossObjectRes.status, 403);
  });

  it("rejects spoofed x-user-id / x-team-id / x-user-role headers without a valid session or RestrictedToken with 401", async () => {
    const { prisma } = createMockPrismaClient();
    const service = new AuthzedRebacService({
      repository: new PrismaAuthzedRebacRepository(prisma),
    });
    const handlers = createAuthzedRebacHandlers({
      service,
      authDeps: createMockAuthDeps([
        {
          rawToken: "tok-alpha",
          teamId: "team_alpha",
          userId: "user_alpha",
          role: "ADMIN",
        },
      ]),
    });

    const spoofedHeaders = {
      "x-user-id": "user_alpha",
      "x-team-id": "team_alpha",
      "x-user-role": "ADMIN",
    };

    const getRes = await handlers.GET(
      makeRequest(
        "GET",
        "/api/v2/docusend_papermaker/authzed-rebac?teamId=team_alpha",
        { headers: spoofedHeaders },
      ),
    );
    assert.equal(getRes.status, 401);
    assert.equal(getRes.headers.get("cache-control"), "no-store");

    const postRes = await handlers.POST(
      makeRequest("POST", "/api/v2/docusend_papermaker/authzed-rebac", {
        headers: spoofedHeaders,
        body: {
          teamId: "team_alpha",
          idempotencyKey: "idem-spoof-1",
          zedToken: "zed_999",
          objectType: "document",
          objectId: "tenant:team_alpha:doc_1",
          subjectId: "tenant:team_alpha:user_alpha",
          relation: "view",
        },
      }),
    );
    assert.equal(postRes.status, 401);
    assert.equal(postRes.headers.get("cache-control"), "no-store");

    const noTeamRes = await handlers.GET(
      makeRequest("GET", "/api/v2/docusend_papermaker/authzed-rebac", {
        headers: spoofedHeaders,
      }),
    );
    assert.equal(noTeamRes.status, 401);
    assert.equal(noTeamRes.headers.get("cache-control"), "no-store");
  });

  it("returns 409 on optimistic lock conflict and stale ZedToken causal violation", async () => {
    const { prisma } = createMockPrismaClient();
    const service = new AuthzedRebacService({
      repository: new PrismaAuthzedRebacRepository(prisma),
    });
    const handlers = createAuthzedRebacHandlers({
      service,
      authDeps: createMockAuthDeps([
        {
          rawToken: "tok-lock",
          teamId: "team_lock",
          userId: "u1",
          role: "ADMIN",
        },
      ]),
    });
    const headers = bearerHeaders("tok-lock");

    const createRes = await handlers.POST(
      makeRequest("POST", "/api/v2/docusend_papermaker/authzed-rebac", {
        headers,
        body: {
          teamId: "team_lock",
          idempotencyKey: "idem-lock-1",
          zedToken: "zed_200",
          objectType: "document",
          objectId: "tenant:team_lock:doc_1",
          subjectId: "tenant:team_lock:u1",
          relation: "edit",
        },
      }),
    );
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { data: { id: string } };

    // Stale expectedVersion -> 409
    const staleVersionRes = await handlers.PATCH(
      makeRequest("PATCH", "/api/v2/docusend_papermaker/authzed-rebac", {
        headers,
        body: {
          id: created.data.id,
          teamId: "team_lock",
          expectedVersion: 99,
          status: "RESOLVED",
        },
      }),
    );
    assert.equal(staleVersionRes.status, 409);

    // Stale ZedToken below high-water revision 200 -> 409
    const staleZedRes = await handlers.POST(
      makeRequest("POST", "/api/v2/docusend_papermaker/authzed-rebac", {
        headers,
        body: {
          teamId: "team_lock",
          idempotencyKey: "idem-lock-2",
          zedToken: "zed_150",
          minZedToken: "zed_200",
          objectType: "document",
          objectId: "tenant:team_lock:doc_2",
          subjectId: "tenant:team_lock:u1",
          relation: "view",
        },
      }),
    );
    assert.equal(staleZedRes.status, 409);
  });

  it("enforces per-tenant 429 rate limiting and 503 circuit breaker isolation", async () => {
    // 429 rate limiter per tenant
    const { prisma } = createMockPrismaClient();
    const rateLimitedService = new AuthzedRebacService({
      repository: new PrismaAuthzedRebacRepository(prisma),
      rateLimiter: new TenantTokenBucketRateLimiter(2, 0.001),
    });
    const rlHandlers = createAuthzedRebacHandlers({
      service: rateLimitedService,
      authDeps: createMockAuthDeps([
        { rawToken: "tok-rl-a", teamId: "team_rl_a", userId: "u1" },
        { rawToken: "tok-rl-b", teamId: "team_rl_b", userId: "u2" },
      ]),
    });

    const reqA = () =>
      rlHandlers.GET(
        makeRequest(
          "GET",
          "/api/v2/docusend_papermaker/authzed-rebac?teamId=team_rl_a",
          { headers: bearerHeaders("tok-rl-a") },
        ),
      );
    assert.equal((await reqA()).status, 200);
    assert.equal((await reqA()).status, 200);
    const blockedA = await reqA();
    assert.equal(blockedA.status, 429);
    assert.ok(Number(blockedA.headers.get("retry-after")) >= 1);

    // Tenant B is unaffected by Tenant A's rate limit
    const okB = await rlHandlers.GET(
      makeRequest(
        "GET",
        "/api/v2/docusend_papermaker/authzed-rebac?teamId=team_rl_b",
        { headers: bearerHeaders("tok-rl-b") },
      ),
    );
    assert.equal(okB.status, 200);

    // 503 per-tenant circuit breaker (5 fails / 30s)
    const failTeamIds = new Set(["team_cb_bad"]);
    const { prisma: flakyPrisma } = createMockPrismaClient({ failTeamIds });
    const cbService = new AuthzedRebacService({
      repository: new PrismaAuthzedRebacRepository(flakyPrisma),
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
      rateLimiter: new TenantTokenBucketRateLimiter(100, 10),
    });
    const cbHandlers = createAuthzedRebacHandlers({
      service: cbService,
      authDeps: createMockAuthDeps([
        { rawToken: "tok-cb-bad", teamId: "team_cb_bad", userId: "u1" },
        { rawToken: "tok-cb-good", teamId: "team_cb_good", userId: "u2" },
      ]),
    });

    for (let i = 0; i < 5; i += 1) {
      const failRes = await cbHandlers.GET(
        makeRequest(
          "GET",
          "/api/v2/docusend_papermaker/authzed-rebac?teamId=team_cb_bad",
          { headers: bearerHeaders("tok-cb-bad") },
        ),
      );
      assert.equal(failRes.status, 503);
    }

    assert.equal(cbService.circuitBreaker.isOpen("team_cb_bad"), true);
    assert.equal(cbService.circuitBreaker.isOpen("team_cb_good"), false);

    // Even if upstream recovers, open circuit blocks team_cb_bad with 503 CIRCUIT_BREAKER_OPEN
    failTeamIds.clear();
    const openCircuitRes = await cbHandlers.GET(
      makeRequest(
        "GET",
        "/api/v2/docusend_papermaker/authzed-rebac?teamId=team_cb_bad",
        { headers: bearerHeaders("tok-cb-bad") },
      ),
    );
    assert.equal(openCircuitRes.status, 503);
    const openJson = (await openCircuitRes.json()) as { error: string };
    assert.equal(openJson.error, "CIRCUIT_BREAKER_OPEN");

    // Healthy tenant remains 200
    const goodRes = await cbHandlers.GET(
      makeRequest(
        "GET",
        "/api/v2/docusend_papermaker/authzed-rebac?teamId=team_cb_good",
        { headers: bearerHeaders("tok-cb-good") },
      ),
    );
    assert.equal(goodRes.status, 200);
  });

  it("fails closed with EnvConfigError / 500 when signing secret env vars are missing", async () => {
    delete process.env.DOCUSEND_AUTHZED_SIGNING_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;

    const { prisma } = createMockPrismaClient();
    const service = new AuthzedRebacService({
      repository: new PrismaAuthzedRebacRepository(prisma),
    });
    const handlers = createAuthzedRebacHandlers({
      service,
      authDeps: createMockAuthDeps([
        { rawToken: "tok-nosecret", teamId: "team_nosecret", userId: "u1" },
      ]),
    });

    await assert.rejects(
      () =>
        service.createIncident(
          { userId: "u1", teamId: "team_nosecret" },
          {
            teamId: "team_nosecret",
            idempotencyKey: "idem-nosecret-1",
            zedToken: "zed_10",
            objectType: "document",
            objectId: "tenant:team_nosecret:doc_1",
            subjectId: "tenant:team_nosecret:u1",
            relation: "view",
          },
        ),
      (err: unknown) => err instanceof EnvConfigError,
    );

    const res = await handlers.POST(
      makeRequest("POST", "/api/v2/docusend_papermaker/authzed-rebac", {
        headers: bearerHeaders("tok-nosecret"),
        body: {
          teamId: "team_nosecret",
          idempotencyKey: "idem-nosecret-2",
          zedToken: "zed_11",
          objectType: "document",
          objectId: "tenant:team_nosecret:doc_2",
          subjectId: "tenant:team_nosecret:u1",
          relation: "view",
        },
      }),
    );
    assert.equal(res.status, 500);
    const json = (await res.json()) as { error: string };
    assert.equal(json.error, "ENV_CONFIG_ERROR");
  });
});
