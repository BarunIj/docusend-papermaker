const test = require("node:test");
const strict = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { PrismaClient } = require("@prisma/client");
const db = new PrismaClient();
const url = new URL(process.env.POSTGRES_PRISMA_URL);
strict.equal(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname), true);
strict.equal(url.pathname.endsWith("_test"), true);
globalThis.prisma = db;
function stub(path, exports) {
  const id = require.resolve(path);
  require.cache[id] = { id, loaded: true, exports };
}
test("simultaneous saves conflict, primary replacement invalidates evidence, frozen rooms reject writes", async (t) => {
  t.after(() => db.$disconnect());
  const team = await db.team.create({
    data: { name: "Review " + randomUUID(), plan: "datarooms" },
  });
  const teamId = team.id;
  const user = await db.user.create({
    data: { teams: { create: { teamId, role: "ADMIN" } } },
  });
  try {
    const doc = await db.document.create({
      data: {
        name: "Cap table.pdf",
        file: "fixture",
        type: "pdf",
        teamId,
        versions: {
          create: {
            versionNumber: 1,
            isPrimary: true,
            file: "fixture",
            type: "pdf",
          },
        },
      },
    });
    const room = await db.dataroom.create({
      data: {
        teamId,
        pId: "dr_" + randomUUID(),
        name: "Private",
        documents: { create: { documentId: doc.id } },
      },
    });
    const id = room.id;
    stub("next-auth", {
      getServerSession: async () => ({ user: { id: user.id } }),
    });
    stub("@/lib/auth/auth-options", { authOptions: {} });
    const handler =
      require("@/pages/api/teams/[teamId]/datarooms/[id]/readiness").default;
    async function call(body, query = {}) {
      const res = {
        statusCode: 200,
        status(code) {
          this.statusCode = code;
          return this;
        },
        setHeader() {},
        send(data) {
          this.data = data;
          return this;
        },
        json(data) {
          this.data = data;
          return this;
        },
        end() {},
      };
      await handler(
        {
          query: { teamId, id, ...query },
          method: body ? "PATCH" : "GET",
          body,
        },
        res,
      );
      return res;
    }
    const initial = await call();
    strict.equal(initial.statusCode, 200);
    const { revision, checklist, index } = initial.data;
    strict.equal(revision, 0);
    const match = checklist.items.find((i) => i.phrases.includes("cap table"));
    match.confirmation = { documentId: index[0].id, version: index[0].version };
    const requests = await Promise.all([
      call({ checklist, revision }),
      call({ checklist, revision }),
    ]);
    strict.deepEqual(requests.map((r) => r.statusCode).sort(), [200, 409]);
    strict.equal((await call()).data.summary.confirmed, 1);
    const changes = await Promise.all([
      call({ checklist, revision: 1 }),
      call({ checklist, revision: 1 }),
    ]);
    strict.deepEqual(changes.map((r) => r.statusCode).sort(), [200, 409]);
    await db.documentVersion.updateMany({
      where: { documentId: doc.id },
      data: { isPrimary: false },
    });
    const removed = await call();
    strict.equal(removed.data.summary.confirmed, 0);
    await db.documentVersion.create({
      data: {
        versionNumber: 2,
        isPrimary: true,
        file: "second",
        type: "pdf",
        documentId: doc.id,
      },
    });
    const replaced = await call();
    strict.equal(replaced.data.summary.confirmed, 0);
    strict.equal(
      replaced.data.results.find((row) => row.item.id === match.id)
        .staleConfirmation,
      true,
    );
    const book = await call(null, { format: "xlsx" });
    strict.ok(Buffer.isBuffer(book.data));
    await db.dataroom.update({ where: { id }, data: { isFrozen: true } });
    strict.equal((await call({ checklist, revision: 2 })).statusCode, 403);
    await db.dataroom.delete({ where: { id } });
    strict.equal(
      await db.dataroomReadiness.count({ where: { dataroomId: id } }),
      0,
    );
  } finally {
    await db.team.delete({ where: { id: teamId } });
    await db.user.delete({ where: { id: user.id } });
  }
});
