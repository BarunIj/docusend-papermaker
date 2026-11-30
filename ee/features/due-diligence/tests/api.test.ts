import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { pathToFileURL } from "node:url";

const directory = mkdtempSync(join(tmpdir(), "papermark-audit-api-"));
const key = Symbol.for("papermark.audit.api.test");
interface TestState {
  session: unknown;
  role: string;
  blocked: boolean;
  operations: unknown[];
  rooms: string[];
  rateBlocked: boolean;
  failure: unknown;
  documents: unknown[];
  sources: unknown[];
  findings: unknown[];
  comparisons: unknown[];
  reviews: unknown[];
  items: unknown[];
  prisma: Record<string, unknown>;
}
const state: TestState = {
  session: null,
  role: "MEMBER",
  blocked: false,
  operations: [],
  rooms: [],
  rateBlocked: false,
  failure: null,
  documents: [],
  sources: [],
  findings: [],
  comparisons: [],
  reviews: [],
  items: [],
  prisma: {},
};
(globalThis as unknown as Record<symbol, unknown>)[key] = state;
const files: Record<string, string> = {
  prisma: `const state=globalThis[Symbol.for("papermark.audit.api.test")];export default new Proxy({}, {get:(_,key)=>state.prisma[key]});`,
  auth: `export const getServerSession=async()=>globalThis[Symbol.for("papermark.audit.api.test")].session;`,
  options: `export const authOptions={};`,
  next: `export const NextRequest=Request;export const NextResponse={json:(body,init)=>Response.json(body,init)};`,
  client: `export const Prisma={};`,
  service: `const state=globalThis[Symbol.for("papermark.audit.api.test")];export const auditView=async(teamId,roomId,auditId)=>{state.operations.push({operation:"read",teamId,roomId,auditId});if(state.failure)throw state.failure;return {findings:[]};};export const mutateAudit=async(ctx,roomId,action)=>{state.operations.push({operation:"mutate",teamId:ctx.teamId,roomId,action});if(state.failure)throw state.failure;return {ok:true};};`,
};
for (const [name, source] of Object.entries(files))
  writeFileSync(join(directory, `${name}.mjs`), source);
const replacements: Record<string, string> = {
  "@/lib/prisma": "prisma",
  "next-auth": "auth",
  "@/lib/auth/auth-options": "options",
  "next/server": "next",
  "@prisma/client": "client",
  "@/ee/features/due-diligence/api/service": "service",
};
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    const file = replacements[specifier];
    return file
      ? {
          url: pathToFileURL(join(directory, `${file}.mjs`)).href,
          shortCircuit: true,
        }
      : nextResolve(specifier, context);
  },
});
const routePromise =
  import("../../../../pages/api/teams/[teamId]/datarooms/[id]/due-diligence/index");
const servicePromise = import("../api/service");
after(() => {
  hooks.deregister();
  rmSync(directory, { recursive: true, force: true });
  delete (globalThis as unknown as Record<symbol, unknown>)[key];
});

const date = new Date("2026-11-30T12:00:00Z");
beforeEach(() => {
  state.session = { user: { id: "user-1" } };
  state.role = "MEMBER";
  state.blocked = false;
  state.operations = [];
  state.rooms = ["room-1"];
  state.rateBlocked = false;
  state.failure = null;
  state.documents = [
    {
      id: "document-1",
      name: "Current document",
      updatedAt: date,
      versions: [
        { id: "version-1", versionNumber: 1, createdAt: date, isPrimary: true },
      ],
    },
  ];
  state.sources = [];
  state.findings = [];
  state.comparisons = [];
  state.reviews = [];
  state.items = [];
  state.prisma = {
    userTeam: {
      findUnique: async (q: {
        where: { userId_teamId: { teamId: string } };
      }) =>
        q.where.userId_teamId.teamId === "team-1"
          ? {
              role: state.role,
              status: "ACTIVE",
              blockedAt: state.blocked ? date : null,
              team: { id: "team-1", plan: "free" },
            }
          : null,
      findMany: async () => [],
    },
    userDataroom: {
      findMany: async () => state.rooms.map((dataroomId) => ({ dataroomId })),
    },
    intelligenceRateLimit: {
      upsert: async () => ({ count: state.rateBlocked ? 10000 : 1 }),
    },
    dataroom: {
      findFirst: async (q: { where: { id: string; teamId: string } }) =>
        q.where.teamId === "team-1" && q.where.id === "room-1"
          ? { id: "room-1", name: "Authorized room", isFrozen: false }
          : null,
    },
    document: { findMany: async () => state.documents },
    dueDiligenceAudit: {
      findFirst: async () => ({
        id: "audit-1",
        teamId: "team-1",
        dataroomId: "room-1",
        status: "COMPLETED",
        baseline: [],
        settings: {},
        title: "Review",
      }),
      findMany: async () => [],
    },
    auditDocument: {
      findMany: async () => state.sources,
      updateMany: async () => ({ count: 0 }),
    },
    auditChecklistItem: { findMany: async () => state.items },
    auditFinding: {
      findMany: async () => state.findings,
      updateMany: async () => ({ count: 0 }),
    },
    auditComparison: { findMany: async () => state.comparisons },
    intelligenceReviewDecision: { findMany: async () => state.reviews },
  };
});

async function request(
  method = "GET",
  body?: unknown,
  extra: {
    teamId?: string;
    roomId?: string;
    auditId?: string;
    headers?: Record<string, string>;
  } = {},
) {
  const { default: route } = await routePromise;
  const response = {
    statusCode: 200,
    body: undefined as unknown,
    headers: {} as Record<string, unknown>,
    setHeader(name: string, value: unknown) {
      this.headers[name] = value;
      return this;
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
    end() {
      return this;
    },
  };
  await route(
    {
      method,
      body,
      query: {
        teamId: extra.teamId ?? "team-1",
        id: extra.roomId ?? "room-1",
        ...(extra.auditId ? { auditId: extra.auditId } : {}),
      },
      headers: {
        host: "localhost:3000",
        origin: "http://localhost:3000",
        "content-type": "application/json",
        ...extra.headers,
      },
    } as never,
    response as never,
  );
  return response;
}

test("audit route denies unauthenticated viewers, foreign teams and blocked members", async () => {
  state.session = null;
  assert.equal((await request()).statusCode, 401);
  state.session = { user: { id: "user-1" } };
  assert.equal(
    (await request("GET", undefined, { teamId: "foreign-team" })).statusCode,
    401,
  );
  state.blocked = true;
  assert.equal((await request()).statusCode, 403);
  assert.deepEqual(state.operations, []);
});

test("data-room scoped members can read only explicitly assigned rooms", async () => {
  state.role = "DATAROOM_MEMBER";
  assert.equal(
    (await request("GET", undefined, { roomId: "room-other" })).statusCode,
    403,
  );
  assert.equal((await request()).statusCode, 200);
  assert.deepEqual(state.operations, [
    {
      operation: "read",
      teamId: "team-1",
      roomId: "room-1",
      auditId: undefined,
    },
  ]);
});

test("audit mutation rejects cross-site requests, invalid bodies and oversized identifiers", async () => {
  assert.equal(
    (
      await request(
        "POST",
        { action: "cancel" },
        { headers: { origin: "https://attacker.example" } },
      )
    ).statusCode,
    403,
  );
  assert.equal(
    (
      await request(
        "POST",
        { action: "cancel" },
        { headers: { "content-type": "text/plain" } },
      )
    ).statusCode,
    415,
  );
  assert.equal(
    (
      await request("POST", {
        action: "updateSettings",
        externalAiEnabled: true,
        reason: "",
      })
    ).statusCode,
    400,
  );
  assert.equal(
    (await request("GET", undefined, { auditId: "a".repeat(129) })).statusCode,
    400,
  );
  assert.deepEqual(state.operations, []);
});

test("audit route disables shared caching and rate limits expensive work", async () => {
  const authorized = await request();
  assert.equal(authorized.headers["Cache-Control"], "private, no-store");
  assert.equal(authorized.headers["X-Content-Type-Options"], "nosniff");
  state.operations = [];
  state.rateBlocked = true;
  const denied = await request("POST", { action: "retry" });
  assert.equal(denied.statusCode, 429);
  assert.equal(denied.headers["Retry-After"], "60");
  assert.deepEqual(state.operations, []);
});

test("audit route never returns storage/provider errors or confidential source text", async () => {
  state.failure = new Error(
    "private-source-excerpt signed-storage-key=secret-test-value",
  );
  const response = await request();
  assert.equal(response.statusCode, 500);
  assert.doesNotMatch(
    JSON.stringify(response.body),
    /private-source|signed-storage|secret-test-value/,
  );
  state.failure = { code: "P2034" };
  assert.equal((await request()).statusCode, 409);
});

test("audit service enforces write permission independently of the route", async () => {
  const { mutateAudit } = await servicePromise;
  await assert.rejects(
    mutateAudit(
      {
        teamId: "team-1",
        userId: "user-1",
        role: "MEMBER",
        permissions: new Set(["datarooms.read"]),
      } as never,
      "room-1",
      { action: "cancel" },
    ),
    (error: unknown) =>
      !!error &&
      typeof error === "object" &&
      "status" in error &&
      error.status === 403,
  );
});

test("removed source documents are redacted from findings, inventory and version comparisons", async () => {
  const { auditView } = await servicePromise;
  const evidence = [
    {
      documentId: "removed-document",
      versionId: "removed-version",
      excerpt: "private-source-excerpt",
    },
  ];
  state.sources = [
    {
      id: "source-removed",
      documentId: "removed-document",
      versionId: "removed-version",
      documentName: "Private contract",
      status: "COMPLETED",
      facts: [{ value: "private-source-excerpt" }],
      classification: {},
    },
  ];
  state.findings = [
    {
      id: "finding-1",
      title: "private-source-excerpt",
      description: "private-source-excerpt",
      severity: "HIGH",
      status: "OPEN",
      evidence,
      sourceVersionIds: ["removed-version"],
      resolution: "private-source-excerpt",
      stale: false,
    },
  ];
  state.comparisons = [
    {
      documentId: "removed-document",
      oldVersionId: "removed-version",
      newVersionId: "version-1",
      result: { text: "private-source-excerpt" },
    },
  ];
  const view = await auditView("team-1", "room-1", "audit-1");
  assert.equal(view.documents.length, 0);
  assert.equal(view.comparisons.length, 0);
  assert.equal(view.findings[0].stale, true);
  assert.deepEqual(view.findings[0].evidence, []);
  assert.doesNotMatch(JSON.stringify(view), /private-source-excerpt/);
});

test("document/version evidence pairs must remain bound to the same authorized source", async () => {
  const { auditView } = await servicePromise;
  state.documents.push({
    id: "document-2",
    name: "Second document",
    updatedAt: date,
    versions: [
      { id: "version-2", versionNumber: 1, createdAt: date, isPrimary: true },
    ],
  });
  state.findings = [
    {
      id: "finding-mismatch",
      title: "Mismatched source claim",
      description: "private-source-excerpt",
      severity: "HIGH",
      status: "OPEN",
      evidence: [
        {
          documentId: "document-1",
          versionId: "version-2",
          excerpt: "private-source-excerpt",
        },
      ],
      sourceVersionIds: ["version-2"],
      stale: false,
    },
  ];
  const view = await auditView("team-1", "room-1", "audit-1");
  assert.equal(view.findings[0].stale, true);
  assert.deepEqual(view.findings[0].evidence, []);
});

test("a prior human verification cannot carry forward to a replacement primary version", async () => {
  const { auditView } = await servicePromise;
  state.sources = [
    {
      id: "current-source",
      documentId: "document-1",
      versionId: "version-1",
      documentName: "Current document",
      status: "COMPLETED",
    },
  ];
  state.items = [
    {
      id: "requirement-1",
      title: "Review contract",
      category: "LEGAL_CONTRACT",
      required: true,
      weight: 1,
      status: "VERIFIED_BY_REVIEWER",
      matchedDocumentIds: ["document-1"],
      verifiedVersionIds: ["version-1"],
      resolution: "Reviewed the current contract.",
    },
  ];
  const verified = await auditView("team-1", "room-1");
  assert.equal(verified.checklist[0].status, "VERIFIED_BY_REVIEWER");

  state.documents = [
    {
      id: "document-1",
      name: "Current document",
      updatedAt: date,
      versions: [
        { id: "version-2", versionNumber: 2, createdAt: date, isPrimary: true },
        {
          id: "version-1",
          versionNumber: 1,
          createdAt: date,
          isPrimary: false,
        },
      ],
    },
  ];
  state.sources.push({
    id: "replacement-source",
    documentId: "document-1",
    versionId: "version-2",
    documentName: "Current document",
    status: "COMPLETED",
  });
  const unverified = await auditView("team-1", "room-1");
  assert.equal(unverified.checklist[0].status, "NEEDS_HUMAN_REVIEW");
  assert.deepEqual(unverified.checklist[0].verifiedVersionIds, []);
  assert.ok(unverified.audit!.readinessScore < verified.audit!.readinessScore);
});
