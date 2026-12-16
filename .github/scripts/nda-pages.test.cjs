const assert = require("node:assert/strict");
const test = require("node:test");

function stub(name, exports) {
  const id = require.resolve(name);
  require.cache[id] = { id, loaded: true, exports };
}

test("lazy page requests stay bound to the NDA signer's session", async () => {
  const view = {
    id: "clinkview1234567890",
    linkId: "link",
    documentId: "document",
    link: { enableAgreement: true },
    viewedAt: new Date(),
    isArchived: false,
    dataroomId: null,
  };
  let reads = 0;
  let session = null;
  stub("@/lib/auth/auth-options", { authOptions: {} });
  stub("@/lib/auth/preview-auth", {});
  stub("@/lib/auth/dataroom-auth", {});
  stub("@/lib/auth/link-session", { verifyLinkSession: async () => session });
  stub("@/lib/signing/clickwrap-access", {
    checkLinkClickwrapAccess: async () => true,
  });
  stub("@/lib/redis", {
    ratelimit: () => ({ limit: async () => ({ success: true }) }),
  });
  stub("@/lib/files/get-file", {});
  stub("@/lib/files/sign-page-links", {});
  stub("@/lib/utils", { log: () => {} });
  stub("@/lib/prisma", {
    __esModule: true,
    default: {
      view: { findUnique: async () => view },
      documentVersion: {
        findUnique: async () => ({ documentId: view.documentId }),
      },
      documentPage: {
        findMany: async () => {
          reads++;
          return [];
        },
      },
    },
  });
  const { POST } = require("@/app/api/views/pages/route");
  const pages = () =>
    POST({
      json: async () => ({
        viewId: view.id,
        documentVersionId: "cversion1234567890",
        pageNumbers: [11],
      }),
    });
  assert.equal((await pages()).status, 403);
  session = {
    viewId: "other",
    documentId: view.documentId,
    linkType: "DOCUMENT_LINK",
  };
  assert.equal((await pages()).status, 403);
  session.viewId = view.id;
  view.isArchived = true;
  assert.equal((await pages()).status, 404);
  assert.equal(reads, 0);
  view.isArchived = false;
  assert.equal((await pages()).status, 200);
  assert.equal(reads, 1);
});
