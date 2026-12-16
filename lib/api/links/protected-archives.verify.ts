import assert from "node:assert/strict";
import test from "node:test";

function stub(path: string, exports: object) {
  const id = require.resolve(path);
  require.cache[id] = { id, loaded: true, exports } as NodeModule;
}

const room = {
  id: "room",
  teamId: "team",
  name: "Test room",
  allowBulkDownload: true,
};
const link = {
  id: "link",
  teamId: "team",
  allowDownload: true,
  dataroom: room,
  enableScreenshotProtection: true,
  enableWatermark: false,
  emailAuthenticated: true,
};
const folder = {
  id: "folder",
  name: "Reports",
  parentId: null,
  path: "/Reports",
  dataroom: room,
};
const visit = {
  id: "visit",
  link,
  viewerEmail: "reader@example.invalid",
  viewedAt: new Date(),
  verified: true,
  dataroom: room,
};
const session = { viewId: visit.id, dataroomId: room.id, verified: true };
const docs = ["pdf", "image"].map((type) => ({
  id: "entry-" + type,
  folderId: folder.id,
  document: {
    id: type,
    name: "Example " + type,
    versions: [
      {
        type,
        storageType: "S3_PATH",
        originalFile: type === "pdf" ? "original.docx" : null,
        file: "rendered." + type,
        fileSize: 2048,
        numPages: 1,
        contentType: type === "pdf" ? "application/pdf" : "image/png",
      },
    ],
  },
}));
const recorded = new Set<string>();
let notifyCount = 0,
  failedPart = 0,
  job: any;
const events: string[] = [];
const batches: any[] = [];
const db = {
  link: { findUnique: async () => link },
  dataroomFolder: {
    findUnique: async () => folder,
    findMany: async () => [folder],
  },
  dataroomDocument: { findMany: async () => docs },
  view: {
    findUnique: async () => visit,
    createMany: async ({ data }: any) => {
      assert.equal(events.at(-1), "COMPLETED");
      assert.equal(data.length, 2);
      const size = recorded.size;
      for (const row of data) {
        assert.equal(row.teamId, room.teamId);
        assert.ok(row.downloadedAt instanceof Date);
        recorded.add(row.id);
      }
      return { count: recorded.size - size };
    },
  },
};
globalThis.prisma = db as unknown as typeof globalThis.prisma;
stub("@/lib/auth/dataroom-auth", {
  getDataroomSessionByLinkIdInPagesRouter: async () => session,
  verifyDataroomSessionInPagesRouter: async () => session,
});
stub("@/lib/integrations/slack/events", {
  notifyDocumentDownload: async () => {
    notifyCount++;
  },
});
stub("@/lib/redis-download-job-store", {
  downloadJobStore: {
    createJob: async ({ type }: any) => ({ id: type + "-job" }),
    updateJob: async (_id: string, update: any) => {
      if (update.status) events.push(update.status);
      return update;
    },
  },
});
stub("@trigger.dev/sdk", {
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  task: (options: any) => ({
    ...options,
    trigger: async (data: any) => {
      job = data;
      return { id: "run" };
    },
  }),
});
stub("@/lib/emails/send-download-ready-email", {
  sendDownloadReadyEmail: async () => {},
});
stub("@/ee/features/storage/config", {
  getTeamStorageConfigById: async () => ({
    bucket: "fixture",
    lambdaFunctionName: "fixture",
  }),
});
stub("@/lib/files/aws-client", {
  getLambdaClientForTeam: async () => ({
    send: async (command: any) => {
      const input = JSON.parse(command.input.Payload);
      batches.push(input);
      const fail = input.zipPartNumber === failedPart;
      return {
        Payload: Buffer.from(
          JSON.stringify({
            statusCode: fail ? 500 : 200,
            body: JSON.stringify(
              fail
                ? {}
                : { downloadUrl: "https://files.example.invalid/result.zip" },
            ),
          }),
        ),
      };
    },
  }),
});
const { bulkDownloadTask } = require("@/lib/trigger/bulk-download");
const bulk = require("@/pages/api/links/download/bulk").default;
const folderDownload =
  require("@/pages/api/links/download/dataroom-folder").default;
async function start(handler: Function) {
  const res = {
    code: 200,
    status(n: number) {
      this.code = n;
      return this;
    },
    json() {},
  };
  await handler(
    {
      method: "POST",
      body: { linkId: link.id, dataroomId: room.id, folderId: folder.id },
      headers: { "x-forwarded-for": "192.0.2.17" },
      socket: {},
    },
    res,
  );
  return res.code;
}

test("room and folder archives carry the stamp, check live permissions and record only completed jobs", async () => {
  for (const handler of [bulk, folderDownload]) {
    const count = recorded.size;
    const notices = notifyCount;
    session.verified = false;
    assert.equal(await start(handler), 403);
    session.verified = true;
    assert.equal(await start(handler), 202);
    assert.equal(job.watermarkConfig.enabled, true);
    const stamp = "IP: 192.0.2.17 | UTC: " + visit.viewedAt.toISOString();
    assert.equal(job.watermarkConfig.config.text, stamp);
    const stale = {
      ...job,
      sourceContext: {
        ...job.sourceContext,
        enableScreenshotProtection: false,
      },
    };
    assert.equal((await bulkDownloadTask.run(stale)).success, false);
    const missing = { ...job, watermarkConfig: { enabled: false } };
    assert.equal((await bulkDownloadTask.run(missing)).success, false);
    assert.equal(recorded.size, count);
    const multi = handler === folderDownload;
    for (const doc of docs)
      doc.document.versions[0].fileSize = multi ? 300 * 1024 * 1024 : 100;
    failedPart = multi ? 2 : 1;
    await assert.rejects(
      bulkDownloadTask.run(job),
      /Archive generation failed/,
    );
    assert.equal(events.at(-1), "FAILED");
    assert.equal(recorded.size, count);
    assert.equal(notifyCount, notices);
    failedPart = 0;
    batches.length = 0;
    assert.equal((await bulkDownloadTask.run(job)).success, true);
    assert.equal(batches.length, multi ? 2 : 1);
    const files = batches.flatMap((b) =>
      Object.values(b.folderStructure).flatMap((f: any) => f.files),
    );
    assert.deepEqual(files.map((f) => f.key).sort(), [
      "rendered.image",
      "rendered.pdf",
    ]);
    assert.ok(files.every((f) => f.needsWatermark));
    assert.ok(batches.every((b) => b.watermarkConfig.config.text === stamp));
    assert.equal(recorded.size, count + 2);
    assert.equal(notifyCount, notices + 1);
    await bulkDownloadTask.run(job);
    assert.equal(recorded.size, count + 2);
    assert.equal(notifyCount, notices + 1);
  }
});
