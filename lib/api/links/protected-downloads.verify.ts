import { PDF } from "@libpdf/core";
import assert from "node:assert/strict";
import test from "node:test";

import {
  allowedSourceUrl,
  annotationService,
  protectedDownloadsUnavailable,
} from "./download-protection";

function stub(path: string, exports: object) {
  const id = require.resolve(path);
  require.cache[id] = { id, loaded: true, exports } as NodeModule;
}

// Exercise real request handlers and PDF rendering. Keep storage, email,
// sessions, rate limiting and notifications local to the test process.
const host = "files.example.invalid";
const key = "test-only";
Object.assign(process.env, {
  NEXTAUTH_URL: "https://app.example.invalid",
  INTERNAL_API_KEY: key,
  NEXT_PRIVATE_UPLOAD_DISTRIBUTION_HOST: host,
  NEXT_PRIVATE_UPLOAD_DISTRIBUTION_HOST_US: "",
});
const stampTime = new Date();
const addr = "192.0.2.41";
const viewerEmail = "reader@example.invalid";
const link = {
  allowDownload: true,
  linkType: "DOCUMENT_LINK",
  enableScreenshotProtection: true,
  enableWatermark: true,
  watermarkConfig: {
    text: "Confidential",
    fontSize: 15,
    rotation: 0,
    position: "middle-center",
    opacity: 0.4,
    color: "#222222",
    isTiled: false,
  },
  teamId: "team",
  dataroomId: "room",
};
const version = {
  type: "pdf",
  file: "source.pdf",
  numPages: 2,
  contentType: "application/pdf",
};
const document = {
  id: "doc",
  name: "Proposal",
  teamId: "team",
  versions: [version],
};
const room = { id: "room", documents: [{ id: "rd", document }] };
const visit = {
  id: "visit",
  link,
  document,
  viewerEmail,
  viewedAt: stampTime,
  verified: true,
  dataroom: room,
  dataroomId: "room",
};
const writes: string[] = [];
let notifications = 0,
  existing = false,
  signed = true;
let otp: { identifier: string; token: string; expires: Date } | undefined;
const sessions: string[] = [];
const db = {
  view: {
    findUnique: async () => visit,
    findFirst: async ({ where }: any) =>
      where.viewType === "DATAROOM_VIEW"
        ? { ...visit, id: where.id ?? "visit" }
        : existing
          ? { id: "previous" }
          : null,
    update: async ({ where, data }: any) => {
      if (data.downloadedAt) writes.push(where.id);
      return { id: where.id };
    },
    create: async () => {
      writes.push("created");
      return { id: "created" };
    },
  },
  verificationToken: {
    create: async ({ data }: any) => {
      otp = data;
    },
    deleteMany: async ({ where }: any) => {
      if (
        !otp ||
        otp.identifier !== where.identifier ||
        (where.token && otp.token !== where.token)
      )
        return { count: 0 };
      otp = undefined;
      return { count: 1 };
    },
  },
};
globalThis.prisma = db as unknown as typeof globalThis.prisma;
stub("@/lib/auth/link-session", {
  verifyLinkSessionInPagesRouter: async () =>
    signed
      ? {
          viewId: "visit",
          linkType: "DOCUMENT_LINK",
          documentId: "doc",
          verified: true,
        }
      : null,
});
stub("@/lib/auth/dataroom-auth", {
  getDataroomSessionByLinkIdInPagesRouter: async () =>
    signed ? { viewId: "visit", dataroomId: "room", verified: true } : null,
  createDataroomSession: async (_room: string, _link: string, id: string) => {
    sessions.push(id);
    return { token: "new-session", expiresAt: Date.now() + 50000 };
  },
  collectFingerprintHeaders: () => ({}),
  generateSessionFingerprint: () => "test",
});
stub("@/lib/redis", {
  ratelimit: () => ({ limit: async () => ({ success: true }) }),
});
stub("@/lib/emails/send-email-otp-verification", {
  sendOtpVerificationEmail: async () => {},
});
stub("@/lib/integrations/slack/events", {
  notifyDocumentDownload: async () => {
    notifications++;
  },
});
stub("@/lib/files/get-file", {
  getFile: async () => "https://" + host + "/source",
});
const annotate = require("@/pages/api/mupdf/annotate-document").default;
const direct = require("@/pages/api/links/download/index").default;
const roomDownload =
  require("@/pages/api/links/download/dataroom-document").default;
const verify = require("@/pages/api/links/download/verify").default;
const ids = { linkId: "link", viewId: "visit", documentId: "doc" };

async function call(
  handler: Function,
  body: object = ids,
  authorization?: string,
) {
  const res = {
    code: 200,
    body: undefined as any,
    headers: {} as Record<string, string>,
    status(code: number) {
      this.code = code;
      return this;
    },
    setHeader(k: string, v: string) {
      this.headers[k] = v;
    },
    json(value: any) {
      this.body = value;
      return this;
    },
    send(value: any) {
      this.body = value;
      return this;
    },
  };
  await handler(
    {
      method: "POST",
      body,
      headers: {
        authorization,
        cookie: "pm_drs_link=unrelated",
        "x-forwarded-for": addr,
      },
      socket: {},
    },
    res,
  );
  return res;
}

test("protected downloads require configured server credentials and an exact HTTPS host", async () => {
  const options = { allowDownload: true, enableScreenshotProtection: true };
  process.env.INTERNAL_API_KEY = " ";
  assert.equal(protectedDownloadsUnavailable(options), true);
  assert.equal(
    protectedDownloadsUnavailable({ ...options, allowDownload: false }),
    false,
  );
  assert.equal(
    protectedDownloadsUnavailable({ ...options, allowDownload: false }, true),
    true,
  );
  assert.equal((await call(annotate)).code, 503);
  assert.equal((await call(direct)).code, 503);
  process.env.INTERNAL_API_KEY = key;
  process.env.NEXT_PRIVATE_UPLOAD_DISTRIBUTION_HOST =
    "https://bad.invalid/path";
  assert.equal(annotationService(), null);
  assert.equal((await call(roomDownload)).code, 503);
  process.env.NEXT_PRIVATE_UPLOAD_DISTRIBUTION_HOST = host;
  assert.equal(protectedDownloadsUnavailable(options), false);
  for (const header of [undefined, "Bearer wrong", "Basic " + key])
    assert.equal((await call(annotate, {}, header)).code, 401);
  for (const url of [
    "http://" + host,
    "https://" + host + ".invalid",
    "https://name@" + host,
    "https://" + host + ":7777",
  ]) {
    assert.equal(allowedSourceUrl(url, [host]), null);
    assert.equal(
      (
        await call(
          annotate,
          { url, numPages: 1, watermarkConfig: link.watermarkConfig },
          "Bearer " + key,
        )
      ).code,
      400,
    );
  }
  assert.deepEqual(writes, []);
});

test("errors and corrupt responses do not count as downloads", async (t) => {
  signed = false;
  assert.equal((await call(direct)).code, 401);
  assert.equal((await call(roomDownload)).code, 401);
  signed = true;
  for (const status of [500, 504, 200]) {
    const fetch = t.mock.method(
      globalThis,
      "fetch",
      async () => new Response("incomplete", { status }),
    );
    for (const handler of [direct, roomDownload]) {
      const result = await call(handler);
      assert.equal(result.code, status === 200 ? 502 : status);
      assert.equal(result.body.downloadUrl, undefined);
    }
    fetch.mock.restore();
  }
  assert.deepEqual(writes, []);
  assert.equal(notifications, 0);
});

test("direct and data room downloads stamp PDFs and images before marking success", async (t) => {
  const pdf = PDF.create();
  pdf.addPage({ width: 612, height: 792 });
  pdf.addPage({ width: 612, height: 792 });
  const bytes = await pdf.save();
  // Indexed 1-bit palette PNG exercises the MuPDF decoder fallback.
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAQAAAAEAAQMAAABmvDolAAAAA1BMVEX///+nxBvIAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAH0lEQVRoge3BAQ0AAADCoPdPbQ43oAAAAAAAAAAAvg0hAAABmmDh1QAAAABJRU5ErkJggg==",
    "base64",
  );
  t.mock.method(globalThis, "fetch", async (input: string | URL, init: any) => {
    const url = new URL(input);
    assert.equal(init.redirect, "error");
    if (url.hostname === host)
      return new Response(version.type === "image" ? png : bytes);
    assert.equal(url.pathname, "/api/mupdf/annotate-document");
    const result = await call(
      annotate,
      JSON.parse(init.body),
      init.headers.Authorization,
    );
    return new Response(result.body, { status: result.code });
  });
  for (const type of ["pdf", "image"]) {
    version.type = type;
    existing = type === "image";
    for (const handler of [direct, roomDownload]) {
      const before = writes.length;
      const result = await call(handler);
      assert.equal(result.code, 200);
      assert.equal(result.headers["Content-Type"], "application/pdf");
      const pages = (await PDF.load(result.body)).getPages();
      assert.equal(pages.length, type === "image" ? 1 : 2);
      for (const page of pages) {
        const text = page.extractText().text;
        assert.ok(
          text.includes("IP: " + addr + " | UTC: " + stampTime.toISOString()),
        );
        assert.ok(text.includes("Confidential"));
      }
      assert.equal(writes.length, before + 1);
      assert.equal(notifications, before + 1);
    }
  }
  assert.deepEqual(writes, ["visit", "created", "visit", "previous"]);
  link.enableScreenshotProtection = false;
  link.enableWatermark = false;
  assert.equal(
    (await call(direct)).body.downloadUrl,
    "https://" + host + "/source",
  );
  assert.equal(writes.length, 5);
});

test("a verification code creates a session only for its original visit and cannot be replayed", async () => {
  const request = { ...ids, email: viewerEmail };
  assert.equal((await call(verify, request)).code, 200);
  assert.ok(otp);
  const code = otp.token;
  assert.equal(
    (await call(verify, { ...request, viewId: "other", code })).code,
    401,
  );
  assert.equal((await call(verify, { ...request, code: 123456 })).code, 401);
  const accepted = await call(verify, { ...request, code });
  assert.equal(accepted.code, 200);
  assert.match(accepted.headers["Set-Cookie"], /pm_drs_link=new-session/);
  assert.equal((await call(verify, { ...request, code })).code, 401);
  assert.deepEqual(sessions, ["visit"]);
});
