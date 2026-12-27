const { PrismaClient } = require("@prisma/client");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const test = require("node:test");

function stub(name, exports) {
  const id = require.resolve(name);
  require.cache[id] = { id, loaded: true, exports };
}

test("a real NDA receipt and a matching link session are both required to renew a page URL", async (t) => {
  const url = new URL(
    process.env.POSTGRES_PRISMA_URL ?? "postgresql://invalid",
  );
  assert.ok(
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
      url.pathname.endsWith("_test"),
  );
  const db = new PrismaClient();
  globalThis.prisma = db;
  process.env.CLICKWRAP_SIGNING_KEY = "synthetic-session-test";
  const team = await db.team.create({
    data: { name: "NDA refresh " + randomUUID() },
  });
  const teamId = team.id;
  t.after(async () => {
    try {
      await db.team.delete({ where: { id: teamId } });
    } finally {
      await db.$disconnect();
    }
  });
  const sessions = new Map();
  let allowed = true;
  let cookie;
  const issued = [];
  // Simulate the cookie jar, Redis transport and signer. The route, verifier,
  // clickwrap certificate, session payload and ORM filters are production code.
  stub("next/headers", {
    cookies: () => ({ get: () => cookie && { value: cookie } }),
  });
  stub("@/lib/redis", {
    redis: {
      get: async (key) =>
        sessions.has(key) ? JSON.parse(sessions.get(key)) : null,
      set: async (key, value) => sessions.set(key, value),
      del: async (key) => sessions.delete(key),
      expire: async () => true,
      incr: async () => 1,
    },
    ratelimit: () => ({ limit: async () => ({ success: allowed }) }),
  });
  stub("@/lib/auth/auth-options", { authOptions: {} });
  stub("@/lib/auth/preview-auth", {});
  stub("@/lib/files/get-file", {
    getFile: async ({ data }) => {
      issued.push(data);
      return "signed-page";
    },
  });
  stub("@/lib/files/sign-page-links", { signPageLinks: async () => null });
  const { POST } = require("@/app/api/views/pages/route");
  const { createLinkSession } = require("@/lib/auth/link-session");
  const {
    createClickwrapResponse,
  } = require("@/lib/signing/clickwrap-certificate");
  const email = "reader@example.invalid";
  const agreement = await db.agreement.create({
    data: {
      name: "Test NDA",
      teamId,
      content: "First revision",
      signingProvider: "CLICKWRAP",
      contentType: "TEXT",
    },
  });
  const document = await db.document.create({
    data: {
      teamId,
      name: "Protected.pdf",
      file: "fixture",
      type: "pdf",
      versions: {
        create: {
          type: "pdf",
          file: "fixture",
          versionNumber: 1,
          isPrimary: true,
          numPages: 12,
          pages: { create: { pageNumber: 11, file: "private-page-11" } },
        },
      },
    },
    include: { versions: true },
  });
  const documentId = document.id;
  const { id: linkId } = await db.link.create({
    data: {
      teamId,
      documentId,
      linkType: "DOCUMENT_LINK",
      enableAgreement: true,
      agreementId: agreement.id,
    },
  });
  async function accept(terms) {
    const receipt = await createClickwrapResponse({
      terms,
      linkId,
      name: "Reader",
      email,
      emailVerified: true,
      ip: "192.0.2.1",
    });
    return db.view.create({
      data: {
        linkId,
        documentId,
        teamId,
        viewerEmail: email,
        verified: true,
        agreementResponse: { create: receipt },
      },
    });
  }
  async function open(view) {
    const { token } = await createLinkSession(
      linkId,
      "DOCUMENT_LINK",
      view.id,
      email,
      "192.0.2.1",
      "fixture-browser",
      true,
      undefined,
      documentId,
    );
    cookie = token;
  }
  const pages = (view, overrides = {}) =>
    POST({
      headers: new Headers({ "user-agent": "fixture-browser" }),
      json: async () => ({
        viewId: view.id,
        documentVersionId: document.versions[0].id,
        pageNumbers: [11],
        ...overrides,
      }),
    });
  const first = await accept(agreement);
  assert.equal((await pages(first)).status, 403);
  await open(first);
  const success = await pages(first);
  assert.equal(success.status, 200);
  assert.deepEqual(await success.json(), {
    pages: [{ pageNumber: 11, file: "signed-page" }],
  });
  const other = await db.team.create({
    data: {
      name: "Unrelated team " + randomUUID(),
      documents: {
        create: {
          name: "Unrelated.pdf",
          file: "unrelated",
          type: "pdf",
          versions: {
            create: {
              type: "pdf",
              file: "unrelated",
              versionNumber: 1,
              isPrimary: true,
              numPages: 12,
              pages: {
                create: { pageNumber: 11, file: "other-team-private-page" },
              },
            },
          },
        },
      },
    },
    include: { documents: { include: { versions: true } } },
  });
  try {
    const wrongTeam = await pages(first, {
      documentVersionId: other.documents[0].versions[0].id,
    });
    assert.equal(wrongTeam.status, 403);
    assert.deepEqual(await wrongTeam.json(), {
      message: "Unauthorized access.",
    });
  } finally {
    await db.team.delete({ where: { id: other.id } });
  }
  const excessive = await pages(first, {
    pageNumbers: Array.from({ length: 16 }, (_, i) => i + 1),
  });
  assert.equal(excessive.status, 400);
  allowed = false;
  assert.equal((await pages(first)).status, 429);
  allowed = true;
  await db.view.update({
    where: { id: first.id },
    data: { viewedAt: new Date(Date.now() - 86400000) },
  });
  const expired = await pages(first);
  assert.equal(expired.status, 401);
  assert.deepEqual(await expired.json(), { message: "View session expired." });
  await db.view.update({
    where: { id: first.id },
    data: { viewedAt: new Date() },
  });
  const second = await accept(agreement);
  assert.equal((await pages(second)).status, 403);
  assert.deepEqual(issued, ["private-page-11"]);
  assert.equal((await pages(first)).status, 200);
  const updated = await db.agreement.update({
    where: { id: agreement.id },
    data: { content: "Second revision" },
  });
  assert.equal((await pages(first)).status, 403);
  assert.deepEqual(issued, ["private-page-11", "private-page-11"]);
  const current = await accept(updated);
  await open(current);
  assert.equal((await pages(current)).status, 200);
  await db.link.update({
    where: { id: linkId },
    data: { expiresAt: new Date(Date.now() - 1000) },
  });
  assert.equal((await pages(current)).status, 403);
  assert.deepEqual(issued, Array(3).fill("private-page-11"));
  await db.link.update({ where: { id: linkId }, data: { expiresAt: null } });
  await open(current);
  assert.equal((await pages(current)).status, 200);
  await db.link.update({
    where: { id: linkId },
    data: { isArchived: true },
  });
  assert.equal((await pages(current)).status, 403);
  assert.deepEqual(issued, Array(4).fill("private-page-11"));
});
