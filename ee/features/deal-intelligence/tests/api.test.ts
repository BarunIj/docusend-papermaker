import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { pathToFileURL } from "node:url";

/** Exercise the actual route + existing auth wrapper, replacing only external transports. */
const directory = mkdtempSync(join(tmpdir(), "papermark-intelligence-api-"));
const stateKey = Symbol.for("papermark.intelligence.api.test");
interface State {
  session: unknown;
  membership: {
    role: string;
    status: string;
    blockedAt: Date | null;
    team: { id: string; plan: string };
  } | null;
  operations: Array<{
    operation: string;
    teamId: string;
    userId?: string;
    action?: unknown;
  }>;
  rateBlocked: boolean;
  failure: Error | null;
  prisma: Record<string, unknown>;
}
const state: State = {
  session: null,
  membership: null,
  operations: [],
  rateBlocked: false,
  failure: null,
  prisma: {},
};
(globalThis as unknown as Record<symbol, unknown>)[stateKey] = state;
const stubSources: Record<string, string> = {
  prisma: `const state=globalThis[Symbol.for("papermark.intelligence.api.test")]; export default new Proxy({}, {get:(_,key)=>state.prisma[key]});`,
  auth: `export const getServerSession=async()=>globalThis[Symbol.for("papermark.intelligence.api.test")].session;`,
  options: `export const authOptions={};`,
  next: `export const NextRequest=Request; export const NextResponse={json:(body,init)=>Response.json(body,init)};`,
  service: `const state=globalThis[Symbol.for("papermark.intelligence.api.test")];
    export class IntelligenceRequestError extends Error { constructor(status,message){super(message);this.status=status;} }
    export const getIntelligenceDashboard=async(teamId)=>{state.operations.push({operation:"dashboard",teamId});if(state.failure)throw state.failure;return {investors:[]};};
    export const performDealAction=async(teamId,userId,action)=>{state.operations.push({operation:"mutation",teamId,userId,action});if(state.failure)throw state.failure;return {ok:true};};
    export const generateIntelligenceReport=async(teamId,action)=>{state.operations.push({operation:"report",teamId,action});return {report:{title:"Engagement report"}};};`,
};
for (const [name, source] of Object.entries(stubSources))
  writeFileSync(join(directory, `${name}.mjs`), source);
const replacements: Record<string, string> = {
  "@/lib/prisma": "prisma",
  "next-auth": "auth",
  "@/lib/auth/auth-options": "options",
  "next/server": "next",
  "@/ee/features/deal-intelligence/lib/server": "service",
};
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    const replacement = replacements[specifier];
    return replacement
      ? {
          url: pathToFileURL(join(directory, `${replacement}.mjs`)).href,
          shortCircuit: true,
        }
      : nextResolve(specifier, context);
  },
});
const routePromise =
  import("../../../../pages/api/teams/[teamId]/deal-intelligence/index");
const serverPromise = import("../lib/server");
after(() => {
  hooks.deregister();
  rmSync(directory, { recursive: true, force: true });
  delete (globalThis as unknown as Record<symbol, unknown>)[stateKey];
});

beforeEach(() => {
  state.session = { user: { id: "user-1" } };
  state.membership = {
    role: "MEMBER",
    status: "ACTIVE",
    blockedAt: null,
    team: { id: "team-1", plan: "free" },
  };
  state.operations = [];
  state.failure = null;
  state.rateBlocked = false;
  state.prisma = {
    userTeam: {
      findUnique: async (query: {
        where: { userId_teamId: { teamId: string } };
      }) =>
        query.where.userId_teamId.teamId === state.membership?.team.id
          ? state.membership
          : null,
    },
    intelligenceRateLimit: {
      upsert: async () => ({ count: state.rateBlocked ? 1000 : 1 }),
    },
    dealIntelligenceSettings: { findUnique: async () => null },
    dealInvestor: { findFirst: async () => null },
  };
});

async function request(
  method = "GET",
  body?: unknown,
  extra: { teamId?: string; headers?: Record<string, string> } = {},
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
    json(value: unknown) {
      this.body = value;
      return this;
    },
  };
  await route(
    {
      method,
      body,
      query: { teamId: extra.teamId ?? "team-1" },
      headers: {
        host: "localhost:3000",
        "content-type": "application/json",
        origin: "http://localhost:3000",
        ...extra.headers,
      },
    } as never,
    response as never,
  );
  return response;
}

test("route requires authentication before reading private investor information", async () => {
  state.session = null;
  const response = await request();
  assert.equal(response.statusCode, 401);
  assert.deepEqual(state.operations, []);
});

test("a member cannot query another workspace or reuse revoked membership", async () => {
  assert.equal(
    (await request("GET", undefined, { teamId: "team-2" })).statusCode,
    401,
  );
  state.membership!.status = "REMOVED";
  assert.equal((await request()).statusCode, 403);
  state.membership!.status = "ACTIVE";
  state.membership!.blockedAt = new Date();
  assert.equal((await request()).statusCode, 403);
  assert.deepEqual(state.operations, []);
});

test("external/dataroom-scoped roles cannot see team-wide findings or notes", async () => {
  state.membership!.role = "DATAROOM_MEMBER";
  assert.equal((await request()).statusCode, 403);
  state.membership!.role = "UNRECOGNIZED_ROLE";
  assert.equal((await request()).statusCode, 403);
  assert.deepEqual(state.operations, []);
});

test("authorized dashboard requests use the authenticated team and disable shared caching", async () => {
  const response = await request();
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["Cache-Control"], "private, no-store");
  assert.deepEqual(state.operations, [
    { operation: "dashboard", teamId: "team-1" },
  ]);
});

test("mutations enforce same origin, JSON type and strict input schemas", async () => {
  assert.equal(
    (
      await request(
        "POST",
        { action: "refresh" },
        { headers: { origin: "https://attacker.example" } },
      )
    ).statusCode,
    403,
  );
  assert.equal(
    (
      await request(
        "POST",
        { action: "refresh" },
        { headers: { "sec-fetch-site": "cross-site" } },
      )
    ).statusCode,
    403,
  );
  assert.equal(
    (
      await request(
        "POST",
        { action: "refresh" },
        { headers: { "content-type": "text/plain" } },
      )
    ).statusCode,
    415,
  );
  assert.equal(
    (
      await request("POST", {
        action: "createDeal",
        title: "Valid title",
        teamId: "team-2",
      })
    ).statusCode,
    400,
  );
  assert.equal(
    (await request("POST", { action: "createDeal", title: " " })).statusCode,
    400,
  );
  assert.deepEqual(state.operations, []);
});

test("scoring configuration requires manager approval while ordinary pipeline updates work", async () => {
  const settings = { action: "updateSettings", weights: { views: 20 } };
  assert.equal((await request("POST", settings)).statusCode, 403);
  assert.deepEqual(state.operations, []);
  assert.equal(
    (
      await request("POST", {
        action: "updateInvestor",
        investorId: "investor-1",
        stage: "Engaged",
      })
    ).statusCode,
    200,
  );
  state.membership!.role = "MANAGER";
  assert.equal((await request("POST", settings)).statusCode, 200);
  assert.equal(
    (state.operations.at(-1) as State["operations"][number] | undefined)
      ?.userId,
    "user-1",
  );
});

test("rate limits and unsupported methods prevent service work", async () => {
  state.rateBlocked = true;
  assert.equal((await request()).statusCode, 429);
  assert.deepEqual(state.operations, []);
  state.rateBlocked = false;
  const response = await request("DELETE");
  assert.equal(response.statusCode, 405);
  assert.equal(response.headers.Allow, "GET, POST");
  assert.deepEqual(state.operations, []);
});

test("unexpected provider/database errors never expose credentials or private metadata", async (context) => {
  const logs: unknown[] = [];
  context.mock.method(console, "error", (...args: unknown[]) => {
    logs.push(args);
  });
  state.failure = new Error(
    "private-investor@example.test credential=secret-test-value",
  );
  const response = await request();
  assert.equal(response.statusCode, 500);
  assert.doesNotMatch(
    JSON.stringify(response.body),
    /private-investor|credential|secret-test-value/,
  );
  assert.doesNotMatch(
    JSON.stringify(logs),
    /private-investor|credential|secret-test-value/,
  );
});

test("service associates people only with explicit matching verified identity", async () => {
  const { verifiedIdentity } = await serverPromise;
  assert.equal(
    verifiedIdentity(
      {
        verified: true,
        viewerEmail: "REVIEWER@example.test",
        viewer: { email: "reviewer@example.test", teamId: "team-1" },
      },
      "team-1",
    ),
    "reviewer@example.test",
  );
  assert.equal(
    verifiedIdentity(
      { verified: false, viewerEmail: "reviewer@example.test" },
      "team-1",
    ),
    null,
  );
  assert.equal(
    verifiedIdentity(
      {
        verified: true,
        viewerEmail: "reviewer@example.test",
        viewer: { email: "different@example.test", teamId: "team-1" },
      },
      "team-1",
    ),
    null,
  );
  assert.equal(
    verifiedIdentity(
      {
        verified: true,
        viewerEmail: "reviewer@example.test",
        viewer: { email: "reviewer@example.test", teamId: "team-2" },
      },
      "team-1",
    ),
    null,
  );
});

test("service rejects cross-tenant investor mutation before writes", async () => {
  const { performDealAction } = await serverPromise;
  const reads: unknown[] = [];
  state.prisma.dealInvestor = {
    findFirst: async (query: unknown) => {
      reads.push(query);
      return null;
    },
    update: async () => {
      throw new Error("Unexpected write");
    },
  };
  await assert.rejects(
    performDealAction("team-1", "user-1", {
      action: "updateInvestor",
      investorId: "foreign-investor",
      stage: "Engaged",
    }),
    (error: unknown) =>
      !!error &&
      typeof error === "object" &&
      "status" in error &&
      error.status === 404,
  );
  assert.deepEqual(reads, [
    { where: { id: "foreign-investor", teamId: "team-1" } },
  ]);
});

test("scheduling uses one UTC week key and honors explicit disable", async () => {
  const { getReportSchedule } = await import("../lib/scheduled");
  assert.deepEqual(
    getReportSchedule(
      { reportFrequency: "weekly" },
      new Date("2026-11-29T23:00:00Z"),
    ),
    { period: "weekly", dedupeKey: "report:weekly:2026-11-23" },
  );
  assert.deepEqual(
    getReportSchedule(
      { reportFrequency: "weekly" },
      new Date("2026-11-30T00:00:00Z"),
    ),
    { period: "weekly", dedupeKey: "report:weekly:2026-11-30" },
  );
  assert.equal(
    getReportSchedule(
      {
        reports: { enabled: false, cadence: "daily" },
        reportFrequency: "daily",
      },
      new Date(),
    ),
    null,
  );
});

test("outbound workflows require explicit approval and a saved endpoint selection", async () => {
  const { automationSchema, dealActionSchema } =
    await import("../lib/validation");
  const { allowedWebhookUrl, webhookTargetHash, deliverIntelligenceActions } =
    await import("../lib/delivery");
  const settings = {
    enabled: true,
    actions: ["authorized_webhook"],
    triggers: ["first_visit"],
  };
  assert.equal(automationSchema.safeParse(settings).success, false);
  assert.equal(
    automationSchema.safeParse({ ...settings, externalActionsApproved: true })
      .success,
    false,
  );
  assert.equal(
    automationSchema.safeParse({
      ...settings,
      externalActionsApproved: true,
      webhookId: "allowed-webhook",
    }).success,
    true,
  );
  assert.equal(
    dealActionSchema.safeParse({
      action: "updateSettings",
      settings: { webhookAuthorizationHash: "a".repeat(64) },
    }).success,
    false,
  );
  assert.equal(allowedWebhookUrl("https://webhook.example.test/receive"), true);
  for (const uri of [
    "http://webhook.example.test/receive",
    "https://localhost/",
    "https://user:pass@webhook.example.test/",
    "https://10.0.0.1/",
    "https://webhook.example.test:9443/",
  ])
    assert.equal(allowedWebhookUrl(uri), false);
  assert.notEqual(
    webhookTargetHash({ id: "a", url: "https://hook.example.test/first" }),
    webhookTargetHash({ id: "a", url: "https://hook.example.test/changed" }),
  );

  // A stale event claim cannot authorize an external transport when settings were revoked.
  state.prisma.dealIntelligenceSettings = {
    findUnique: async () => ({
      settings: { automation: { ...settings, enabled: false } },
    }),
  };
  assert.deepEqual(
    await deliverIntelligenceActions({
      teamId: "team-1",
      eventId: "claim",
      trigger: "first_visit",
      assigneeId: "user-1",
      actions: ["email_notification", "authorized_webhook"],
      occurredAt: new Date(),
    }),
    {
      email_notification: "not-authorized",
      authorized_webhook: "not-authorized",
    },
  );
});
