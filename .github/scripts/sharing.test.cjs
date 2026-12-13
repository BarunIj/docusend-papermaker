// Exercise actual handlers and PostgreSQL. Only replace sign-in and outside services.
const assert = require("node:assert/strict");
const test = require("node:test");
const { PrismaClient } = require("@prisma/client");
const { NextRequest } = require("next/server");
const { PDFDocument } = require("pdf-lib");
const { checkDatabase } = require("./policy.mjs");

function stub(name, exports) {
  const id = require.resolve(name);
  require.cache[id] = { id, loaded: true, exports };
}

async function request(handler, method, body, query = {}) {
  const res = {
    code: 200,
    status(code) {
      this.code = code;
      return this;
    },
    json(value) {
      this.value = value;
      return this;
    },
    end(value) {
      this.value = value;
      return this;
    },
    setHeader() {},
  };
  await handler({ method, headers: {}, body, query }, res);
  return res;
}

test("a private PDF belongs to its workspace and a successful visit to its link", async (t) => {
  checkDatabase(
    process.env.POSTGRES_PRISMA_URL,
    process.env.POSTGRES_PRISMA_URL_NON_POOLING,
  );
  const db = new PrismaClient();
  globalThis.prisma = db;
  const user = await db.user.create({ data: { name: "Test owner" } });
  const outsider = await db.user.create({ data: { name: "Other workspace" } });
  let teamId;
  t.after(async () => {
    try {
      if (teamId) await db.team.delete({ where: { id: teamId } });
      await db.user.deleteMany({
        where: { id: { in: [user.id, outsider.id] } },
      });
    } finally {
      await db.$disconnect();
    }
  });

  let session = { user };
  const auth = { getServerSession: async () => session };
  stub("next-auth", auth);
  stub("next-auth/next", auth);
  stub("@/pages/api/auth/[...nextauth]", { authOptions: {} });
  stub("@/lib/auth/auth-options", { authOptions: {} });
  const upload = "https://storage.invalid/upload";
  const file = "https://storage.invalid/deck.pdf";
  stub("@/lib/files/aws-client", {
    getTeamS3ClientAndConfig: async () => ({
      client: {},
      config: { bucket: "test" },
    }),
  });
  stub("@aws-sdk/s3-request-presigner", { getSignedUrl: async () => upload });
  stub("@/lib/files/get-file", { getFile: async () => file });
  stub("@/lib/redis", {
    redis: {
      set: async () => true,
      sadd: async () => 1,
      expire: async () => 1,
    },
  });
  stub("@/lib/trigger/pdf-to-image-route", {
    convertPdfToImageRoute: { trigger: async () => {} },
  });
  stub("@/lib/trigger/optimize-video-files", { processVideo: {} });
  stub("@/lib/webhook/triggers/document-created", {
    sendDocumentCreatedWebhook: async () => {},
  });
  stub("@/lib/webhook/triggers/link-created", {
    sendLinkCreatedWebhook: async () => {},
  });
  stub("@/lib/tracking/record-link-view", { recordLinkView: async () => {} });
  stub("@/lib/integrations/slack/events", {
    notifyDocumentView: async () => {},
  });

  const teams = require("@/pages/api/teams/index").default;
  const sign = require("@/pages/api/file/s3/get-presigned-post-url").default;
  const documents =
    require("@/pages/api/teams/[teamId]/documents/index").default;
  const { POST } = require("@/app/api/views/route");
  const { putFile } = require("@/lib/files/put-file");

  const first = await request(teams, "GET");
  assert.equal(first.code, 200);
  teamId = first.value[0].id;
  assert.deepEqual(
    (await request(teams, "GET")).value.map((team) => team.id),
    [teamId],
  );

  const pdf = await PDFDocument.create();
  pdf.addPage();
  const original = new File([await pdf.save()], "Deck.pdf", {
    type: "application/pdf",
  });
  const input = {
    teamId,
    fileName: original.name,
    contentType: original.type,
    docId: "doc_demo",
  };
  session = null;
  assert.equal((await request(sign, "POST", input)).code, 401);
  session = { user: outsider };
  assert.equal((await request(sign, "POST", input)).code, 403);
  session = { user };
  let uploads = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url === upload) {
      assert.equal(init.method, "PUT");
      assert.equal(init.body, original);
      uploads++;
      return new Response(null);
    }
    assert.equal(new URL(url).pathname, "/api/file/s3/get-presigned-post-url");
    const res = await request(sign, "POST", JSON.parse(init.body));
    return Response.json(res.value, { status: res.code });
  });
  const stored = await putFile({ file: original, teamId });
  assert.equal(uploads, 1);
  assert.equal(stored.type, "S3_PATH");
  assert.ok(stored.data.startsWith(teamId + "/"));
  const body = {
    name: original.name,
    url: stored.data,
    storageType: stored.type,
    numPages: stored.numPages,
    type: "pdf",
    contentType: original.type,
    createLink: true,
    fileSize: stored.fileSize,
  };
  session = { user: outsider };
  assert.equal((await request(documents, "POST", body, { teamId })).code, 404);
  session = { user };
  const created = await request(documents, "POST", body, { teamId });
  assert.equal(created.code, 201);
  const doc = created.value;
  assert.equal(doc.links.length, 1);
  assert.equal(doc.versions.length, 1);
  assert.equal(await db.document.count({ where: { teamId } }), 1);
  const linkId = doc.links[0].id;
  const email = "visitor@example.org";
  session = null;
  const visit = (documentVersionId) =>
    POST(
      new NextRequest("http://localhost:3000/api/views", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": "CI fixture",
        },
        body: JSON.stringify({
          linkId,
          documentVersionId,
          documentName: doc.name,
          hasPages: false,
          userId: null,
          ownerId: user.id,
          email,
        }),
      }),
    );
  assert.equal((await visit("missing-version")).status, 404);
  assert.equal(await db.view.count({ where: { linkId } }), 0);
  const result = await visit(doc.versions[0].id);
  assert.equal(result.status, 200);
  const response = await result.json();
  assert.equal(response.file, file);
  const visits = await db.view.findMany({ where: { linkId } });
  assert.equal(visits.length, 1);
  assert.equal(visits[0].id, response.viewId);
  assert.equal(visits[0].documentId, doc.id);
  assert.equal(visits[0].viewerEmail, email);
});
