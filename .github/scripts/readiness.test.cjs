const assert = require("node:assert/strict");
const test = require("node:test");

function stub(name, exports) {
  const id = require.resolve(name);
  require.cache[id] = { id, loaded: true, exports };
}

test("room readiness is scoped, revision checked, and exported without external calls", async (t) => {
  const teamId = "team";
  const id = "room";
  const documentId = "room-financials";
  const versionDate = new Date("2026-06-01T00:00:00.000Z");
  let session = null;
  let entitled = false;
  let frozen = false;
  let saved = null;
  let versionId = "primary";
  let writes = 0;
  const db = {
    userTeam: {
      findUnique: async ({ where }) =>
        where.userId_teamId.teamId === teamId
          ? {
              role: "DATAROOM_MEMBER",
              status: "ACTIVE",
              blockedAt: null,
              team: { id: teamId },
            }
          : null,
    },
    userDataroom: {
      findMany: async () => (entitled ? [{ dataroomId: id }] : []),
    },
    dataroom: {
      findUnique: async ({ where, select }) => {
        assert.deepEqual(where, { id, teamId });
        assert.deepEqual(select.documents.where, { document: { teamId } });
        assert.equal(select.documents.select.document.select.file, undefined);
        return {
          id,
          name: "Deal room",
          isFrozen: frozen,
          readiness: saved,
          folders: [],
          documents: [
            {
              id: documentId,
              orderIndex: 0,
              folderId: null,
              document: {
                id: "document",
                name: "Financial statements.pdf",
                updatedAt: versionDate,
                versions: [
                  { id: versionId, versionNumber: 1, updatedAt: versionDate },
                ],
              },
            },
          ],
        };
      },
    },
    dataroomReadiness: {
      create: async ({ data }) => {
        assert.equal(data.dataroomId, id);
        assert.equal(saved, null);
        writes++;
        saved = { revision: 1, checklist: data.checklist };
      },
      updateMany: async ({ where, data }) => {
        assert.equal(where.dataroomId, id);
        if (where.revision !== saved?.revision) return { count: 0 };
        writes++;
        saved = {
          revision: saved.revision + data.revision.increment,
          checklist: data.checklist,
        };
        return { count: 1 };
      },
    },
    $transaction: async (action, options) => {
      assert.equal(options.isolationLevel, "Serializable");
      return action(db);
    },
  };

  stub("next-auth", { getServerSession: async () => session });
  stub("@/lib/auth/auth-options", { authOptions: {} });
  stub("@/lib/prisma", { __esModule: true, default: db });
  const outbound = t.mock.method(globalThis, "fetch", () => {
    throw new Error("Unexpected outbound request");
  });
  const route =
    require("@/pages/api/teams/[teamId]/datarooms/[id]/readiness").default;

  async function request(method, body, query = {}) {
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
      send(value) {
        this.value = value;
        return this;
      },
    };
    await route({ method, query: { teamId, id, ...query }, body }, res);
    return res;
  }

  assert.equal((await request("GET")).code, 401);
  session = { user: { id: "staff" } };
  assert.equal((await request("GET")).code, 403);
  entitled = true;
  assert.equal(
    (await request("GET", undefined, { teamId: "other" })).code,
    401,
  );

  const initial = await request("GET");
  assert.equal(initial.code, 200);
  assert.equal(initial.value.revision, 0);
  assert.equal(initial.headers["Cache-Control"], "private, no-store");

  const entry = initial.value.index.find(({ id }) => id === documentId);
  const checklist = {
    sector: "general",
    items: [
      {
        id: "annuals",
        title: "Financial statements",
        section: "Financial",
        requirement: "required",
        phrases: ["financial statements"],
        confirmation: { documentId, version: entry.version },
      },
    ],
  };
  const first = await request("PATCH", { revision: 0, checklist });
  assert.equal(first.code, 200);
  assert.equal(first.value.revision, 1);
  assert.equal(first.value.summary.confirmedPercent, 100);
  assert.equal((await request("PATCH", { revision: 0, checklist })).code, 409);

  const invalid = structuredClone(checklist);
  invalid.items[0].confirmation.documentId = "other-room-file";
  assert.equal(
    (await request("PATCH", { revision: 1, checklist: invalid })).code,
    409,
  );
  versionId = "replacement";
  const current = await request("GET");
  assert.equal(current.value.summary.coveragePercent, 0);
  assert.equal(current.value.results[0].status, "review");
  assert.equal(current.value.results[0].staleConfirmation, true);

  const replacement = structuredClone(checklist);
  replacement.items[0].confirmation.version = current.value.index[0].version;
  assert.equal(
    (await request("PATCH", { revision: 1, checklist: replacement })).value
      .revision,
    2,
  );
  frozen = true;
  assert.equal(
    (await request("PATCH", { revision: 2, checklist: replacement })).code,
    403,
  );
  assert.equal(writes, 2);
  const report = await request("GET", undefined, { format: "xlsx" });
  assert.equal(report.code, 200);
  assert.equal(
    report.headers["Content-Disposition"],
    'attachment; filename="m-and-a-readiness.xlsx"',
  );
  assert.equal(report.value.toString("utf8", 0, 2), "PK");
  assert.equal(outbound.mock.callCount(), 0);
});
