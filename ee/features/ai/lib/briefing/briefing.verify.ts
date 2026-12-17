import { requestAsyncStorage } from "next/dist/client/components/request-async-storage.external";
import { NextRequest } from "next/server";

import type { PrismaClient } from "@prisma/client";
import assert from "node:assert/strict";
import test, { after, mock } from "node:test";
import { PDFDocument } from "pdf-lib";

import { generateBriefing, groundDraft } from "./generate";

// The OpenAI singleton captures fetch on first use. Keep one isolated
// transport for this test process and replace only its implementation.
const network = mock.method(
  globalThis,
  "fetch",
  async (_input: unknown, _init: RequestInit): Promise<Response> => {
    throw new Error("Unexpected outbound request");
  },
);
after(() => network.mock.restore());

const quote = "Annual revenue was $15 million in 2025.";
const page = {
  dataroomDocumentId: "room-doc",
  name: "Accounts.pdf",
  page: 3,
  versionNumber: 2,
  text: quote,
};
const fact = { text: quote, source: 1, quote };
const draft = {
  summary: [fact],
  metrics: [{ label: "Revenue 2025", value: "$15 million", source: 1, quote }],
  checklist: [
    {
      kind: "Request" as const,
      text: "Request audited accounts.",
      source: 1,
      quote,
    },
  ],
};

function completion(result: unknown) {
  return Response.json({
    id: "resp_123",
    model: "gpt-4.1-mini",
    status: "completed",
    output: [
      {
        type: "message",
        role: "assistant",
        id: "msg_123",
        content: [
          {
            type: "output_text",
            annotations: [],
            text: JSON.stringify(result),
          },
        ],
      },
    ],
  });
}

test("only verified claims survive, with server-owned destinations", () => {
  const result = groundDraft(
    {
      summary: [
        fact,
        { ...fact, source: 0 },
        { ...fact, source: 2 },
        { ...fact, quote: "Wrong page" },
        { ...fact, text: "Revenue was $90 million." },
        { ...fact, text: "Revenue reached 5 million." },
      ],
      metrics: [
        ...draft.metrics,
        { ...draft.metrics[0], value: "$40 million" },
        { ...draft.metrics[0], value: "5 million" },
      ],
      checklist: [
        ...draft.checklist,
        { ...draft.checklist[0], quote: "" },
        { ...draft.checklist[0], text: "Audited accounts are missing." },
        { ...draft.checklist[0], text: "Request accounts. Cash is missing." },
      ],
    },
    [page],
  );
  assert.equal(result.omitted, true);
  for (const items of [result.summary, result.metrics, result.checklist]) {
    assert.equal(items.length, 1);
    assert.deepEqual(items[0].citation, {
      dataroomDocumentId: "room-doc",
      name: "Accounts.pdf",
      page: 3,
      versionNumber: 2,
      quote,
    });
  }
});

test("a matching number cannot justify reversing or changing the quoted fact", () => {
  const quote = "Revenue fell by 10% during the quarter.";
  const evidence = { ...page, text: quote };
  const claims = [
    "Revenue grew by 10% during the quarter.",
    "Revenue did not fall by 10% during the quarter.",
    "Revenue fell by 10% during the year.",
    "Revenue fell by 10% per month.",
  ].map((text) => ({ source: 1, quote, text }));
  const result = groundDraft(
    {
      summary: [...claims, { source: 1, quote, text: quote }],
      metrics: [],
      checklist: claims.map((claim) => ({
        ...claim,
        kind: "Red flag" as const,
      })),
    },
    [evidence],
  );
  assert.deepEqual(
    result.summary.map((item) => item.text),
    [quote],
  );
  assert.deepEqual(result.checklist, []);
  assert.equal(result.omitted, true);
});

test("metrics cannot change labels, omit units, cherry-pick periods or negate a fact", () => {
  const metric = draft.metrics[0];
  const denial = "We cannot confirm that revenue was $15 million in 2025.";
  const excerpt = "revenue was $15 million in 2025.";
  const result = groundDraft(
    {
      summary: [{ source: 2, text: excerpt, quote: excerpt }],
      metrics: [
        metric,
        { ...metric, label: "Profit 2025" },
        { ...metric, value: "$15" },
        { ...metric, label: "Revenue 2024" },
        { ...metric, source: 2, quote: denial },
        { ...metric, quote: "Annual revenue was $15 million" },
        {
          ...metric,
          source: 3,
          quote: "Revenue was $11 million and losses were $15 million.",
        },
      ],
      checklist: [],
    },
    [
      page,
      { ...page, text: denial },
      { ...page, text: "Revenue was $11 million and losses were $15 million." },
    ],
  );
  assert.equal(result.summary.length, 0);
  assert.equal(result.metrics.length, 1);
  assert.equal(result.metrics[0].label, "Revenue 2025");
  assert.equal(result.omitted, true);
});

test("a decimal point is not a sentence break and a change is not the amount", () => {
  const clipped = "Revenue was $15";
  const growth = "Revenue grew by 10%.";
  const result = groundDraft(
    {
      summary: [clipped, clipped + ".", growth].map((text) => ({
        source: 1,
        quote: text,
        text,
      })),
      metrics: [
        { source: 1, quote: clipped, label: "Revenue", value: "$15" },
        { source: 1, quote: growth, label: "Revenue", value: "10%" },
        {
          source: 1,
          quote: "Revenue was $15.4 million.",
          label: "Revenue",
          value: "$15.4 million",
        },
      ],
      checklist: [],
    },
    [{ ...page, text: "Revenue was $15.4 million. Revenue grew by 10%." }],
  );
  assert.deepEqual(
    result.summary.map((item) => item.text),
    [growth],
  );
  assert.deepEqual(
    result.metrics.map((item) => item.value),
    ["$15.4 million"],
  );
});

test("large rooms use multiple passes, retaining physical pages through synthesis", async () => {
  network.mock.mockImplementation(async (_url: unknown, init: RequestInit) => {
    const { input, store } = JSON.parse(String(init.body));
    assert.equal(store, false);
    const sources = JSON.parse(input);
    const source = sources.at(-1);
    return completion({
      summary: [
        {
          text: source.text.slice(0, 24),
          source: source.source,
          quote: source.text.slice(0, 24),
        },
      ],
      metrics: [],
      checklist: [],
    });
  });
  process.env.OPENAI_API_KEY = "local-test";
  const pages = Array.from({ length: 10 }, (_, i) => ({
    ...page,
    page: i + 1,
    text:
      "Statement for section " +
      String(i + 1).padStart(2, "0") +
      ".".repeat(10000),
  }));
  const result = await generateBriefing(pages, new AbortController().signal);
  assert.equal(result.summary[0].citation.page, 10);
  assert.equal(network.mock.callCount(), 3);
});

test("the room endpoint checks the visit, current access, paginated index and real PDF text", async (t) => {
  Object.assign(process.env, {
    OPENAI_API_KEY: "local-test",
    INTERNAL_API_KEY: "test",
    NEXT_PUBLIC_BASE_URL: "https://app.invalid",
    EDGE_CONFIG: "https://edge-config.vercel.com/ecfg_test?token=test",
    UPSTASH_REDIS_REST_URL: "https://redis.invalid",
    UPSTASH_REDIS_REST_TOKEN: "test",
    UPSTASH_REDIS_REST_LOCKER_URL: "https://redis.invalid",
    UPSTASH_REDIS_REST_LOCKER_TOKEN: "test",
  });
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("Quarterly statements");
  pdf.addPage();
  pdf.addPage().drawText(quote);
  const bytes = await pdf.save();
  const second = await PDFDocument.create();
  const risk = "The largest client may cancel with short notice.";
  second.addPage().drawText(risk);
  const secondBytes = await second.save();

  const room = { linkId: "link", dataroomId: "room" };
  const session = {
    ...room,
    viewId: "visit",
    viewerId: "visitor",
    verified: true,
    expiresAt: Date.now() + 60000,
    ipAddress: "127.0.0.1",
  };
  const link = {
    dataroomId: "room",
    id: "link",
    enableAgreement: true,
    agreement: {
      id: "nda",
      teamId: "team",
      name: "NDA",
      content: "Terms",
      signingProvider: "CLICKWRAP",
      deletedAt: null,
    },
    teamId: "team",
    linkType: "DATAROOM_LINK",
    enableAIAgents: true,
    permissionGroupId: "permissions",
    groupId: null as string | null,
    allowList: [],
    denyList: [] as string[],
    visitorGroups: [],
    emailAuthenticated: true,
    expiresAt: null as Date | null,
    dataroom: {
      teamId: "team",
      agentsEnabled: true,
      vectorStoreId: "vs_room",
      isFrozen: false,
    },
    team: { agentsEnabled: true },
  };
  const docs = ["first", "second", "stale", "sheet", "private"].map((id) => ({
    id,
    document: {
      id: "doc-" + id,
      name: id + ".pdf",
      versions: [
        {
          id: "version-" + id,
          versionNumber: 2,
          contentType:
            id === "sheet" ? "application/vnd.ms-excel" : "application/pdf",
          fileId: "file-" + id,
          storageType: id === "second" ? "S3_PATH" : "VERCEL_BLOB",
          file:
            id === "second"
              ? "team/second/report.pdf"
              : "https://example.public.blob.vercel-storage.com/" + id + ".pdf",
        },
      ],
    },
  }));
  let allowed = ["first", "second", "stale", "sheet"];
  let queriedGroup = "";
  const controls = async ({ where }: { where: { groupId: string } }) => {
    queriedGroup = where.groupId;
    assert.equal((where as { canView?: boolean }).canView, true);
    return allowed.map((itemId) => ({ itemId, itemType: "DATAROOM_DOCUMENT" }));
  };
  const { getClickwrapRevision } = await import("@/lib/signing/clickwrap");
  const signedRevision = getClickwrapRevision(link.agreement);
  let revokedVisit = false;
  const original = globalThis.prisma;
  globalThis.prisma = {
    view: {
      findFirst: async () =>
        revokedVisit ? null : { viewerEmail: "reader@example.com", link },
    },
    dataroomFolder: { findMany: async () => [] },
    agreementResponse: {
      findFirst: async ({ where }: { where: { clickwrapRevision: string } }) =>
        where.clickwrapRevision === signedRevision ? { id: "receipt" } : null,
    },
    permissionGroupAccessControls: { findMany: controls },
    viewerGroupAccessControls: { findMany: controls },
    dataroomDocument: {
      findMany: async ({ where }: { where: { id: { in: string[] } } }) =>
        docs.filter((d) => where.id.in.includes(d.id)),
    },
  } as unknown as PrismaClient;
  t.after(() => {
    globalThis.prisma = original;
  });
  let revoked = false;
  let revokeReceipt = false;
  let limited = false;
  let slowQuota = false;
  let providerFails = false;
  let incorrect = false;
  const opened: string[] = [];
  let calls = 0;
  const file = (id: string) => ({
    id: "file-" + id,
    vector_store_id: "vs_room",
    status: "completed",
    attributes: {
      teamId: "team",
      dataroomId: "room",
      dataroomDocumentId: id,
      documentId: "doc-" + id,
      versionId: id === "stale" ? "old" : "version-" + id,
    },
  });
  network.mock.mockImplementation(async (input: unknown, init: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname === "edge-config.vercel.com")
      return Response.json({ ai: ["team"] });
    if (url.hostname === "redis.invalid") {
      const commands = JSON.parse(String(init.body));
      if (commands[0][0] === "get")
        return Response.json([
          { result: Buffer.from(JSON.stringify(session)).toString("base64") },
        ]);
      // Keep session reads available, but let the real limiter reach its timeout.
      if (slowQuota) return new Promise<Response>(() => {});
      const out = { result: [limited ? -1 : 1, 3] };
      return Response.json(
        Array.isArray(commands[0]) ? commands.map(() => out) : out,
      );
    }
    if (
      url.hostname === "app.invalid" &&
      url.pathname === "/api/file/s3/get-presigned-get-url"
    ) {
      assert.equal(JSON.parse(String(init.body)).key, "team/second/report.pdf");
      return Response.json({
        url: "https://storage.invalid/second.pdf?signature=private",
      });
    }
    if (
      url.hostname === "example.public.blob.vercel-storage.com" ||
      url.hostname === "storage.invalid"
    ) {
      opened.push(url.pathname);
      return new Response(
        Buffer.from(url.pathname === "/first.pdf" ? bytes : secondBytes),
      );
    }
    if (url.pathname === "/v1/vector_stores/vs_room/files") {
      const more = !url.searchParams.has("after");
      const data = more
        ? [file("private"), file("first"), file("stale")]
        : [file("second")];
      return Response.json({
        object: "list",
        data,
        has_more: more,
        last_id: data.at(-1)?.id,
      });
    }
    if (url.pathname === "/v1/responses") {
      calls++;
      if (providerFails)
        return Response.json(
          { error: { message: "private provider data" } },
          { status: 500 },
        );
      if (revoked) allowed = [];
      if (revokeReceipt) link.agreement.content = "Revised terms";
      if (incorrect)
        return completion({ ...draft, summary: [{ ...fact, source: 300 }] });
      return completion({
        ...draft,
        summary: [{ ...fact, source: 2 }],
        metrics: [{ ...draft.metrics[0], source: 2 }],
        checklist: [{ kind: "Red flag", text: risk, source: 3, quote: risk }],
      });
    }
    throw new Error("Unexpected request");
  });

  const { POST } = await import("@/app/(ee)/api/ai/store/briefing/route");
  let request: NextRequest;
  t.mock.method(requestAsyncStorage, "getStore", () => ({
    cookies: request.cookies,
  }));
  function post(data: object = room, cookie = true) {
    request = new NextRequest("http://localhost/api/ai/store/briefing", {
      method: "POST",
      body: JSON.stringify(data),
      headers: cookie ? { cookie: "pm_drs_link=token" } : {},
    });
    return POST(request);
  }
  await t.test(
    "denies missing or mismatched sessions, caller file IDs and revoked access before reading PDFs",
    async () => {
      assert.equal((await post(room, false)).status, 401);
      assert.equal((await post({ ...room, dataroomId: "other" })).status, 401);
      assert.equal(
        (await post({ ...room, documentId: "private" })).status,
        400,
      );
      revokedVisit = true;
      assert.equal((await post()).status, 401);
      revokedVisit = false;
      link.agreement.content = "Revised terms";
      assert.equal((await post()).status, 401);
      link.agreement.content = "Terms";
      session.verified = false;
      assert.equal((await post()).status, 403);
      session.verified = true;
      link.team.agentsEnabled = false;
      assert.equal((await post()).status, 403);
      link.team.agentsEnabled = true;
      link.dataroom.agentsEnabled = false;
      assert.equal((await post()).status, 403);
      link.dataroom.agentsEnabled = true;
      link.enableAIAgents = false;
      assert.equal((await post()).status, 403);
      link.enableAIAgents = true;
      link.dataroom.isFrozen = true;
      assert.equal((await post()).status, 403);
      link.dataroom.isFrozen = false;
      link.expiresAt = new Date(0);
      assert.equal((await post()).status, 403);
      link.expiresAt = null;
      link.denyList = ["reader@example.com"];
      assert.equal((await post()).status, 403);
      link.denyList = [];
      assert.equal(calls, 0);
      assert.deepEqual(opened, []);
    },
  );
  await t.test(
    "returns two permitted PDFs, preserves the blank page offset and hides internal IDs",
    async () => {
      const response = await post();
      const result = await response.json();
      assert.equal(response.status, 200, JSON.stringify(result));
      assert.equal(response.headers.get("Cache-Control"), "private, no-store");
      assert.equal(queriedGroup, "permissions");
      assert.deepEqual(opened, ["/first.pdf", "/second.pdf"]);
      assert.deepEqual(result.coverage, {
        total: 4,
        reviewed: 2,
        nonPdfFiles: 1,
        unindexedFiles: 1,
        readablePages: 3,
        unreadablePages: 1,
      });
      assert.equal(result.summary[0].citation.page, 3);
      assert.equal(result.summary[0].citation.versionNumber, 2);
      assert.equal(result.metrics[0].citation.dataroomDocumentId, "first");
      assert.equal(result.checklist[0].citation.dataroomDocumentId, "second");
      assert.doesNotMatch(
        JSON.stringify(result),
        /vs_room|version-|file-first|blob\.vercel|private/,
      );
    },
  );
  await t.test(
    "a quota timeout stops storage reads and paid generation",
    { timeout: 15000 },
    async () => {
      const before = { reads: opened.length, calls };
      slowQuota = true;
      try {
        const response = await post();
        assert.equal(response.status, 503);
        assert.deepEqual({ reads: opened.length, calls }, before);
      } finally {
        slowQuota = false;
      }
    },
  );
  await t.test(
    "rate limits, honors legacy groups and rejects empty scopes",
    async () => {
      limited = true;
      assert.equal((await post()).status, 429);
      limited = false;
      link.groupId = "legacy";
      allowed = [];
      assert.equal((await post()).status, 422);
      assert.equal(queriedGroup, "legacy");
      allowed = ["first", "second", "stale", "sheet"];
    },
  );
  await t.test(
    "never leaks provider errors, unsupported summaries or a result after permission revocation",
    async () => {
      providerFails = true;
      const failure = await post();
      assert.equal(failure.status, 502);
      assert.doesNotMatch(await failure.text(), /private provider/);
      providerFails = false;
      incorrect = true;
      assert.equal((await post()).status, 422);
      incorrect = false;
      revokeReceipt = true;
      assert.equal((await post()).status, 409);
      revokeReceipt = false;
      link.agreement.content = "Terms";
      revoked = true;
      assert.equal((await post()).status, 409);
    },
  );
});
