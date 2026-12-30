import { PrismaClient, type Role } from "@prisma/client";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createClickwrapResponse } from "./clickwrap-certificate";

// Exercise the production filters and handlers on a disposable database.
const url = new URL(process.env.POSTGRES_PRISMA_URL ?? "postgresql://invalid");
assert.ok(
  ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
    url.pathname.endsWith("_test"),
  "Use a migrated localhost database ending in _test",
);
const db = new PrismaClient();
globalThis.prisma = db;
process.env.CLICKWRAP_SIGNING_KEY = "fixture-only";

function stub(name: string, exports: object) {
  const id = require.resolve(name);
  require.cache[id] = { id, loaded: true, exports } as NodeModule;
}
let userId: string | undefined;
stub("next-auth", {
  getServerSession: async () => (userId ? { user: { id: userId } } : null),
});
stub("@/lib/auth/auth-options", { authOptions: {} });
stub("@/lib/featureFlags/request-list", {
  resolveRequestListEnabled: async () => true,
});
const { checkLinkClickwrapAccess } = require("./clickwrap-access");
let viewerSession:
  | {
      linkId: string;
      dataroomId: string;
      viewId: string;
      viewerId: string;
      verified: boolean;
    }
  | undefined;
const verifyDataroomSession = async (
  _req: unknown,
  linkId: string,
  roomId: string,
) =>
  viewerSession?.linkId === linkId &&
  viewerSession.dataroomId === roomId &&
  (await checkLinkClickwrapAccess(linkId, viewerSession.viewId))
    ? viewerSession
    : null;
stub("@/lib/auth/dataroom-auth", {
  verifyDataroomSession,
  verifyDataroomSessionInPagesRouter: verifyDataroomSession,
});
const exportTemplate =
  require("@/pages/api/teams/[teamId]/agreements/[agreementId]/download").default;
const agreementList =
  require("@/pages/api/teams/[teamId]/agreements/index").default;
const manage =
  require("@/pages/api/teams/[teamId]/agreements/[agreementId]/index").default;
const list =
  require("@/pages/api/teams/[teamId]/agreements/[agreementId]/responses/index").default;
const download =
  require("@/pages/api/teams/[teamId]/agreements/[agreementId]/responses/[responseId]/download").default;
const requestList =
  require("@/pages/api/teams/[teamId]/datarooms/[id]/request-list").default;
const portal = require("@/pages/api/request-lists/viewer").default;

async function call(
  handler: Function,
  query: object,
  method = "GET",
  body?: object,
) {
  const res = {
    code: 200,
    data: undefined as any,
    headers: {} as Record<string, string>,
    setHeader(name: string, value: string) {
      this.headers[name] = value;
    },
    status(code: number) {
      this.code = code;
      return this;
    },
    end() {},
    send(data: unknown) {
      this.data = data;
    },
    json(data: unknown) {
      this.data = data;
    },
  };
  await handler(
    { query, method, body, headers: { "content-type": "application/json" } },
    res,
  );
  return res;
}

test("agreement staff, assigned rooms, verified client requests and revoked access", async (t) => {
  const teamId = randomUUID();
  const otherId = randomUUID();
  const staff = randomUUID();
  const email = "client@example.invalid";
  t.after(async () => {
    await db.team.deleteMany({ where: { id: { in: [teamId, otherId] } } });
    await db.user.deleteMany({ where: { id: staff } });
    await db.$disconnect();
  });
  await db.team.createMany({
    data: [
      { id: teamId, name: "Team", limits: { datarooms: 2 } },
      { id: otherId, name: "Other team" },
    ],
  });
  await db.user.create({
    data: { id: staff, teams: { create: { teamId: otherId, role: "ADMIN" } } },
  });
  const setRole = async (
    role: Role,
    status = "ACTIVE",
    blockedAt: Date | null = null,
  ) => {
    const values = { role, status, blockedAt };
    await db.userTeam.upsert({
      where: { userId_teamId: { userId: staff, teamId } },
      create: { teamId, userId: staff, ...values },
      update: values,
    });
  };
  const terms = await db.agreement.create({
    data: {
      teamId,
      name: "Test NDA",
      content: "Keep private.",
      signingProvider: "CLICKWRAP",
      contentType: "TEXT",
    },
  });
  const viewer = await db.viewer.create({
    data: { teamId, email, verified: true },
  });
  const common = { teamId, agreementId: terms.id };
  async function room(name: string) {
    const { id: dataroomId } = await db.dataroom.create({
      data: { teamId, name, pId: randomUUID(), requestListEnabled: true },
    });
    const { id: linkId } = await db.link.create({
      data: {
        ...common,
        linkType: "DATAROOM_LINK",
        dataroomId,
        allowList: [],
        denyList: [],
        emailAuthenticated: true,
        enableNotification: false,
        enableAgreement: true,
      },
    });
    const receipt = await createClickwrapResponse({
      terms,
      linkId,
      name: "Alex",
      email,
      emailVerified: true,
      ip: "192.0.2.1",
    });
    const { id: viewId } = await db.view.create({
      data: {
        teamId,
        dataroomId,
        linkId,
        viewType: "DATAROOM_VIEW",
        viewerEmail: email,
        viewerId: viewer.id,
        verified: true,
        agreementResponse: { create: receipt },
      },
    });
    return { dataroomId, viewId, linkId, responseId: receipt.id! };
  }
  const first = await room("First");
  const second = await room("Second");
  const query = { ...common, responseId: first.responseId };
  const denied = async () => {
    for (const route of [list, download]) {
      const res = await call(route, query);
      assert.ok([401, 403, 404].includes(res.code));
      assert.equal(Buffer.isBuffer(res.data), false);
      assert.ok(!JSON.stringify(res.data ?? {}).includes(email));
    }
  };
  await denied();
  userId = staff;
  await denied();
  await setRole("ADMIN", "INACTIVE");
  await denied();
  await setRole("ADMIN", "ACTIVE", new Date());
  await denied();
  await setRole("DATAROOM_MEMBER");
  await denied();
  await db.userDataroom.create({
    data: { teamId, userId: staff, dataroomId: first.dataroomId },
  });
  const summary = await call(exportTemplate, common, "POST");
  assert.equal(summary.code, 200);
  assert.match(summary.data, /Total responses: 1\b/);
  const visible = await call(list, query);
  assert.equal(visible.code, 200);
  assert.deepEqual(
    visible.data.responses.map((r: any) => r.id),
    [first.responseId],
  );
  assert.equal((await call(agreementList, common)).data[0]._count.responses, 1);
  assert.equal(
    (await call(download, { ...common, responseId: second.responseId })).code,
    404,
  );
  const pdf = await call(download, query);
  assert.equal(pdf.code, 200);
  assert.equal(pdf.headers["Cache-Control"], "private, no-store");
  assert.equal(pdf.data.subarray(0, 5).toString(), "%PDF-");
  assert.equal((await call(manage, common, "PUT")).code, 403);
  assert.equal(
    (await call(manage, common, "PATCH", { content: "Changed" })).code,
    403,
  );
  await db.userDataroom.deleteMany({ where: { userId: staff, teamId } });
  await denied();
  assert.equal((await call(exportTemplate, common, "POST")).code, 404);
  await setRole("ADMIN");
  assert.equal((await call(list, query)).data.responses.length, 2);
  assert.equal(
    (await call(download, { ...common, responseId: second.responseId })).code,
    200,
  );
  await db.agreementResponse.update({
    where: { id: second.responseId },
    data: { clickwrapCertificate: Buffer.from("modified") },
  });
  assert.equal(
    (await call(download, { ...common, responseId: second.responseId })).code,
    409,
  );

  const owner = { teamId, id: first.dataroomId };
  const client = { dataroomId: first.dataroomId, linkId: first.linkId };
  viewerSession = {
    ...client,
    viewId: first.viewId,
    viewerId: viewer.id,
    verified: true,
  };
  // Exercise upload finalization with fixture object storage. The room,
  // document, task submission and attachment all use PostgreSQL.
  let metadata: Record<string, string> = {};
  stub("@/lib/files/aws-client", {
    getTeamS3ClientAndConfig: async () => ({
      config: { bucket: "fixture" },
      client: {
        send: async () => ({
          ContentType: "application/pdf",
          ContentLength: 650,
          Metadata: metadata,
        }),
      },
    }),
  });
  stub("@/lib/api/documents/process-document", {
    processDocument: async ({ documentData }: any) =>
      db.document.create({
        data: {
          teamId,
          name: documentData.name,
          file: documentData.key,
          originalFile: documentData.key,
          type: "pdf",
          contentType: "application/pdf",
          isExternalUpload: true,
        },
        include: { versions: true },
      }),
  });
  stub("@/lib/trigger/dataroom-change-notification", {});
  stub("@/lib/trigger/dataroom-upload-notification", {});
  const { POST } = require("@/app/(ee)/api/links/[id]/upload/route");
  const submit = async (taskId: string) =>
    POST(
      {
        json: async () => ({
          dataroomId: first.dataroomId,
          taskId,
          documentData: {
            name: "Checklist.pdf",
            storageType: "S3_PATH",
            key: teamId + "/doc_AB12/Checklist.pdf",
          },
        }),
      },
      { params: { id: first.linkId } },
    );
  for (const category of ["KYC", "Tax", "Onboarding"]) {
    const create = (address: string) =>
      call(requestList, owner, "POST", {
        action: "create",
        title: category,
        category,
        type: "UPLOAD",
        email: address,
      });
    const mine = await create(email);
    const other = await create("other@example.invalid");
    assert.equal(mine.code, 201);
    assert.equal(other.code, 201);
    const opened = await call(portal, { ...client, taskId: mine.data.id });
    assert.equal(opened.code, 200);
    assert.deepEqual(
      opened.data.tasks.map((v: any) => v.id),
      [mine.data.id],
    );
    assert.deepEqual(
      (await call(portal, { ...client, taskId: other.data.id })).data.tasks,
      [],
    );
    if (category === "KYC") {
      assert.equal((await submit(other.data.id)).status, 403);
      assert.equal((await submit(mine.data.id)).status, 403);
      metadata = {
        "task-id": mine.data.id,
        "viewer-id": viewer.id,
        "dataroom-id": first.dataroomId,
        "link-id": first.linkId,
      };
      assert.equal((await submit(mine.data.id)).status, 200);
      assert.equal((await submit(mine.data.id)).status, 403);
      const submitted = await db.task.findUniqueOrThrow({
        where: { id: mine.data.id },
        include: { uploads: true },
      });
      assert.equal(submitted.status, "SUBMITTED");
      assert.equal(submitted.uploads.length, 1);
      assert.equal(submitted.uploads[0].viewerId, viewer.id);
    }
  }
  viewerSession.verified = false;
  assert.equal((await call(portal, client)).code, 404);
  viewerSession.verified = true;
  assert.equal((await call(portal, client)).data.tasks.length, 3);
  const allowed = () => checkLinkClickwrapAccess(first.linkId, first.viewId);
  assert.equal(await allowed(), true);
  assert.equal(
    await checkLinkClickwrapAccess(first.linkId, second.viewId),
    false,
  );
  await db.view.update({
    where: { id: first.viewId },
    data: { isArchived: true },
  });
  assert.equal(await allowed(), false);
  await db.view.update({
    where: { id: first.viewId },
    data: { isArchived: false },
  });
  await db.link.update({
    where: { id: first.linkId },
    data: { isArchived: true },
  });
  assert.equal(await allowed(), false);
  await db.link.update({
    where: { id: first.linkId },
    data: { isArchived: false },
  });
  await db.agreement.update({
    where: { id: terms.id },
    data: { content: "Updated NDA" },
  });
  assert.equal(await allowed(), false);
  assert.equal((await call(portal, client)).code, 404);
  assert.equal((await call(download, query)).code, 200);
});
