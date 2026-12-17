const assert = require("node:assert/strict");
const test = require("node:test");
const { PDFDocument, StandardFonts } = require("pdf-lib");

function stub(name, exports) {
  const id = require.resolve(name);
  require.cache[id] = { id, loaded: true, exports };
}

test("room staff draft from current PDFs in the verified bidder's access scope", async (t) => {
  const teamId = "team";
  const dataroomId = "room";
  const conversationId = "question-thread";
  const bidder = { id: "bidder", email: "buyer@example.com", teamId };
  const view = {
    id: "visit",
    isArchived: false,
    teamId,
    dataroomId,
    viewerId: bidder.id,
    linkId: "room-link",
    groupId: "bidder-group",
    verified: true,
  };
  const question = {
    id: "question",
    viewer: bidder,
    view: { ...view },
    content:
      "Before closing, what was the annual recurring revenue for FY 2025?",
  };
  const fileUrl =
    "https://synthetic.public.blob.vercel-storage.com/financials.pdf";
  const visibleFile = {
    id: "room-financials",
    document: {
      id: "financials",
      name: "Financials.pdf",
      versions: [
        {
          id: "released",
          versionNumber: 3,
          file: fileUrl,
          storageType: "VERCEL_BLOB",
        },
      ],
    },
  };
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage([612, 792]);
  const quote = "Annual recurring revenue was $12 million for FY 2025.";
  pdf.addPage([612, 792]).drawText(quote, { x: 50, y: 700, size: 11, font });
  const pdfData = await pdf.save();

  let session = { user: { id: "reviewer" } };
  let currentNda = true;
  let useGateway = false;
  let duringGateway;
  stub("@/lib/diligence-qa/r38", {
    draftWithR38: async (_question, sources) => {
      assert.equal(sources.length, 1);
      duringGateway();
      // Provider outage falls back to local, extractive quotes.
      return null;
    },
  });
  stub("@/lib/signing/clickwrap-access", {
    checkLinkClickwrapAccess: async (linkId, visitId) =>
      currentNda && linkId === view.linkId && visitId === view.id,
  });
  let entitled = true;
  let primaryVersion = "released";
  const scopeChecks = [];
  function assertDocumentScope(where) {
    const conditions = (item) => [
      item,
      ...(item.AND ?? []).flatMap(conditions),
    ];
    const parts = conditions(where);
    assert.ok(
      parts.some((part) => {
        assert.notEqual(part.id?.in?.includes("ungranted-file"), true);
        return (
          part.dataroomId === dataroomId &&
          part.document?.teamId === teamId &&
          part.document?.downloadOnly === false &&
          part.document?.isExternalUpload === false &&
          part.id?.in.includes(visibleFile.id) &&
          part.OR?.[1]?.folderId?.in.includes("permitted-folder") &&
          !part.OR?.[1]?.folderId?.in.includes("child-of-denied-folder")
        );
      }),
    );
    scopeChecks.push(where);
    return parts;
  }

  stub("next-auth", { getServerSession: async () => session });
  stub("@/lib/auth/auth-options", { authOptions: {} });
  let quotaTimedOut = false;
  stub("@/lib/redis", {
    ratelimit: () => ({
      limit: async () => ({
        success: true,
        reason: quotaTimedOut ? "timeout" : undefined,
      }),
    }),
  });
  stub("@/lib/files/get-file", { getFile: async ({ data }) => data });
  stub("@/lib/prisma", {
    __esModule: true,
    default: {
      userTeam: {
        findUnique: async ({ where }) =>
          where.userId_teamId.teamId === teamId
            ? {
                status: "ACTIVE",
                blockedAt: null,
                role: "DATAROOM_MEMBER",
                team: { id: teamId, plan: "datarooms" },
              }
            : null,
      },
      userDataroom: {
        findMany: async () => (entitled ? [{ dataroomId }] : []),
      },
      conversation: {
        findFirst: async ({ where }) => {
          assert.equal(where.teamId, teamId);
          assert.equal(where.dataroomId, dataroomId);
          assert.equal(where.visibilityMode, "PRIVATE");
          if (where.id !== conversationId) return null;
          return {
            linkId: view.linkId,
            viewerGroupId: view.groupId,
            initialView: view,
            dataroomDocumentId: "ungranted-file",
            participants: [{ viewerId: bidder.id, role: "OWNER" }],
            messages: [question],
          };
        },
      },
      link: {
        findFirst: async ({ where }) => {
          assert.equal(where.id, view.linkId);
          assert.equal(where.teamId, teamId);
          assert.equal(where.dataroomId, dataroomId);
          return {
            id: view.linkId,
            domainSlug: "deals.example.com",
            domainId: "custom-host",
            slug: "review",
            audienceType: "GROUP",
            allowList: [],
            denyList: [],
            enableAIAgents: useGateway,
            team: { agentsEnabled: true, globalBlockList: [] },
            dataroom: { agentsEnabled: true },
            enableAgreement: true,
            group: {
              id: view.groupId,
              teamId,
              dataroomId,
              members: [{ id: "member" }],
              domains: [],
            },
            visitorGroups: [],
          };
        },
      },
      viewerGroupAccessControls: {
        findMany: async ({ where }) => {
          assert.deepEqual(where, { groupId: view.groupId, canView: true });
          return [
            { itemId: visibleFile.id, itemType: "DATAROOM_DOCUMENT" },
            { itemId: "permitted-folder", itemType: "DATAROOM_FOLDER" },
            { itemId: "child-of-denied-folder", itemType: "DATAROOM_FOLDER" },
          ];
        },
      },
      dataroomFolder: {
        findMany: async () => [
          { id: "permitted-folder", parentId: null },
          { id: "denied-folder", parentId: null },
          { id: "child-of-denied-folder", parentId: "denied-folder" },
        ],
      },
      dataroomDocument: {
        findFirst: async ({ where }) => {
          assertDocumentScope(where);
          return null;
        },
        findMany: async ({ where }) => {
          const parts = assertDocumentScope(where);
          if (parts.some((part) => !part.dataroomId && part.id?.in)) {
            return [
              {
                id: visibleFile.id,
                document: { versions: [{ id: primaryVersion }] },
              },
            ];
          }
          return parts.some((part) => part.id?.notIn?.includes(visibleFile.id))
            ? []
            : [visibleFile];
        },
      },
    },
  });

  const fetchPdf = t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url, fileUrl);
    return new Response(pdfData);
  });
  const handler =
    require("@/pages/api/teams/[teamId]/datarooms/[id]/conversations/[conversationId]/diligence-draft").default;
  async function prepare() {
    const res = {
      code: 200,
      headers: {},
      setHeader(name, value) {
        this.headers[name] = value;
      },
      status(code) {
        this.code = code;
        return this;
      },
      json(value) {
        this.value = value;
        return this;
      },
    };
    await handler(
      { method: "POST", query: { teamId, id: dataroomId, conversationId } },
      res,
    );
    return res;
  }

  session = null;
  assert.equal((await prepare()).code, 401);
  session = { user: { id: "reviewer" } };
  entitled = false;
  assert.equal((await prepare()).code, 403);
  entitled = true;
  question.view.viewerId = "different-bidder";
  assert.equal((await prepare()).code, 404);
  question.view.viewerId = bidder.id;
  assert.equal(fetchPdf.mock.callCount(), 0);

  quotaTimedOut = true;
  assert.equal((await prepare()).code, 503);
  assert.equal(fetchPdf.mock.callCount(), 0);
  quotaTimedOut = false;
  const response = await prepare();
  assert.equal(response.code, 200);
  assert.equal(response.headers["Cache-Control"], "private, no-store");
  assert.equal(response.value.priority, "high");
  assert.equal(response.value.category, "Financial");
  assert.equal(response.value.citations.length, 1);
  assert.equal(response.value.citations[0].quote, quote);
  assert.equal(
    response.value.citations[0].href,
    "https://deals.example.com/review/d/room-financials?p=2&citationVersion=released",
  );
  assert.equal(fetchPdf.mock.callCount(), 1);
  assert.ok(scopeChecks.length > 0);

  currentNda = false;
  assert.equal((await prepare()).code, 404);
  currentNda = true;
  question.view.isArchived = true;
  assert.equal((await prepare()).code, 404);
  question.view.isArchived = false;
  visibleFile.document.versions[0].file = "https://other.invalid/document.pdf";
  const unsafe = await prepare();
  assert.deepEqual(unsafe.value.citations, []);
  assert.equal(fetchPdf.mock.callCount(), 1);
  visibleFile.document.versions[0].file = fileUrl;
  primaryVersion = "newer-version";
  const stale = await prepare();
  assert.equal(stale.code, 200);
  assert.deepEqual(stale.value.citations, []);
  useGateway = true;
  primaryVersion = "released";
  duringGateway = () => {
    currentNda = false;
  };
  assert.equal((await prepare()).code, 404);
  currentNda = true;
  duringGateway = () => {
    primaryVersion = "replacement";
  };
  assert.deepEqual((await prepare()).value.citations, []);
  primaryVersion = "released";
  duringGateway = () => {
    question.content = "A different question";
  };
  assert.equal((await prepare()).code, 404);
});
