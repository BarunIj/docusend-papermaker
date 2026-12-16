import type { NextApiRequest, NextApiResponse } from "next";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseEnv } from "node:util";
import { PDFDocument } from "pdf-lib";

import { assertS3Transport, isS3Transport } from "../files/transport";
import { validateFile } from "./render";
import {
  JPEG_PREFIX,
  MAX_PAGES,
  MAX_PDF_MB,
  MAX_PREVIEW_LENGTH,
  reviewFor,
} from "./review";
import { reviewWorkspace } from "./workspace";

const page = {
  title: "Traction",
  page: 1,
  clarity: "Lead with customer growth.",
  metrics: "Show the baseline.",
  callToAction: "Transition to customer retention.",
};
const review = {
  summary: "Explain the growth.",
  pages: [page, { ...page, page: 2 }],
};

test("review must cover every page once in order, with all three critiques", () => {
  const schema = reviewFor(2);
  assert.deepEqual(schema.parse(review), review);
  for (const pages of [
    [page],
    [page, page],
    [...review.pages].reverse(),
    [page, { ...page, page: 2, metrics: " " }],
    [page, { ...page, page: 2, callToAction: undefined }],
  ])
    assert.equal(schema.safeParse({ ...review, pages }).success, false);
});

test("file picker rejects empty, oversized and mismatched files", () => {
  assert.throws(() => validateFile(new File([], "empty.pdf")));
  assert.throws(() => validateFile(new File(["x"], "test.txt")));
  assert.throws(() =>
    validateFile(new File(["x"], "test.pdf", { type: "text/html" })),
  );
  assert.throws(() =>
    validateFile({
      name: "big.pdf",
      type: "application/pdf",
      size: MAX_PDF_MB * 1024 * 1024 + 1,
    } as File),
  );
  assert.doesNotThrow(() => validateFile(new File(["x"], "test.PDF")));
});

test("public API validates requests and responses and fails closed on quota errors", async (t) => {
  process.env.UPSTASH_REDIS_REST_URL = "https://redis.invalid";
  process.env.UPSTASH_REDIS_REST_TOKEN = "test";
  process.env.UPSTASH_REDIS_REST_LOCKER_URL = "https://redis.invalid";
  process.env.UPSTASH_REDIS_REST_LOCKER_TOKEN = "test";
  process.env.OPENAI_API_KEY = "test";
  const { default: handle } = await import("../../pages/api/roast");
  const { Pixmap, ColorSpace } = await import("mupdf");
  function jpeg(width: number) {
    const pixmap = new Pixmap(ColorSpace.DeviceRGB, [0, 0, width, 8], false);
    try {
      pixmap.clear(255);
      return JPEG_PREFIX + Buffer.from(pixmap.asJPEG(85)).toString("base64");
    } finally {
      pixmap.destroy();
    }
  }
  const image = jpeg(16);
  const corrupt =
    JPEG_PREFIX +
    Buffer.from([255, 216, 255, 224, 255, 217]).toString("base64");
  const valid = { kind: "proposal", pages: [image, image] };
  let result = review;
  let calls = 0;
  let blocked = false;

  // Exercise the real AI SDK and limiter, replacing only their HTTP transports.
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (String(url).startsWith("https://redis.invalid")) {
      const command = JSON.parse(String(init.body));
      const value = { result: [blocked ? -1 : 1, 3] };
      return Response.json(
        Array.isArray(command[0]) ? command.map(() => value) : value,
      );
    }
    assert.equal(String(url), "https://api.openai.com/v1/responses");
    calls++;
    const prompt = JSON.parse(String(init.body));
    assert.equal(prompt.store, false);
    assert.match(JSON.stringify(prompt.input), /prospective client/);
    assert.deepEqual(
      prompt.input
        .at(-1)
        .content.map((part: { image_url: string }) => part.image_url),
      valid.pages,
    );
    return Response.json({
      id: "test",
      created_at: 1700000000,
      model: "gpt-4.1-mini",
      output: [
        {
          type: "message",
          role: "assistant",
          id: "test",
          content: [
            {
              type: "output_text",
              text: JSON.stringify(result),
              annotations: [],
            },
          ],
        },
      ],
    });
  });

  async function request(
    body: unknown,
    method = "POST",
    type = "application/json",
  ) {
    const req = {
      body,
      method,
      headers: { "content-type": type },
    } as NextApiRequest;
    const headers: Record<string, string> = {};
    let status = 0;
    let data: unknown;
    const res = {
      setHeader(name: string, value: string) {
        headers[name] = value;
      },
      status(code: number) {
        status = code;
        return {
          json: (body: unknown) => {
            data = body;
          },
        };
      },
    };
    await handle(req, res as unknown as NextApiResponse);
    return { status, data, headers };
  }

  assert.equal((await request(valid, "GET")).status, 405);
  assert.equal((await request(valid, "POST", "text/plain")).status, 415);
  for (const body of [
    null,
    { ...valid, kind: "arbitrary prompt" },
    { ...valid, pages: [] },
    { ...valid, pages: [corrupt] },
    { ...valid, pages: [jpeg(5000)] },
    { ...valid, pages: ["https://example.org/private"] },
    { ...valid, pages: [image + "x".repeat(MAX_PREVIEW_LENGTH)] },
    { ...valid, pages: Array(MAX_PAGES + 1).fill(image) },
  ])
    assert.equal((await request(body)).status, 400);
  delete process.env.OPENAI_API_KEY;
  assert.equal((await request(valid)).status, 503);
  process.env.OPENAI_API_KEY = "test";
  assert.equal(calls, 0);

  const response = await request(valid);
  assert.equal(response.status, 200);
  assert.equal(response.headers["Cache-Control"], "private, no-store");
  assert.deepEqual(response.data, review);
  result = { ...review, pages: [page] };
  assert.equal((await request(valid)).status, 502);
  blocked = true;
  const limited = await request(valid);
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers["Retry-After"]) > 0);
  assert.equal(calls, 2);
});

test("the example configuration enables sharing with the document uploader", () => {
  const original = process.env.NEXT_PUBLIC_UPLOAD_TRANSPORT;
  try {
    const example = parseEnv(readFileSync(".env.example", "utf8"));
    process.env.NEXT_PUBLIC_UPLOAD_TRANSPORT =
      example.NEXT_PUBLIC_UPLOAD_TRANSPORT;
    assert.equal(isS3Transport(), true);
    assert.doesNotThrow(assertS3Transport);
    process.env.NEXT_PUBLIC_UPLOAD_TRANSPORT = "vercel";
    assert.equal(isS3Transport(), false);
    assert.throws(assertS3Transport, /NEXT_PUBLIC_UPLOAD_TRANSPORT/);
  } finally {
    if (original === undefined) delete process.env.NEXT_PUBLIC_UPLOAD_TRANSPORT;
    else process.env.NEXT_PUBLIC_UPLOAD_TRANSPORT = original;
  }
});

test("workspace lookup distinguishes waiting, failure, no membership and recovery", () => {
  const teams = [
    { id: "a", name: "Personal" },
    { id: "b", name: "Company" },
  ];
  const failed = new Error("503");
  assert.equal(
    reviewWorkspace(undefined, null, true, undefined).status,
    "loading",
  );
  assert.equal(reviewWorkspace(undefined, null, false, failed).status, "error");
  assert.equal(reviewWorkspace(teams, "b", false, failed).status, "error");
  assert.equal(
    reviewWorkspace([{ id: "" }], null, false, undefined).status,
    "error",
  );
  assert.equal(reviewWorkspace([], null, false, undefined).status, "empty");
  const ready = reviewWorkspace(teams, "b", false, undefined);
  assert.equal(ready.status, "ready");
  assert.equal(ready.currentTeam, teams[1]);
  const first = reviewWorkspace(teams, null, false, undefined);
  assert.equal(first.status, "ready");
  assert.equal(first.currentTeam, teams[0]);
});

test("sharing uploads the original PDF and creates a link in the selected workspace", async (t) => {
  process.env.NEXT_PUBLIC_UPLOAD_TRANSPORT = "s3";
  process.env.NEXT_PUBLIC_BASE_URL = "https://app.invalid";
  process.env.NEXT_PUBLIC_MARKETING_URL = "https://share.invalid";
  const { createReviewLink } = await import("./share");
  const pdf = await PDFDocument.create();
  pdf.addPage();
  pdf.addPage();
  const file = new File([new Uint8Array(await pdf.save())], "original.pdf", {
    type: "application/pdf",
  });
  const key = "team/doc_id/original.pdf";
  let uploaded = false;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/api/file/s3/get-presigned-post-url")) {
      assert.equal(JSON.parse(String(init.body)).teamId, "team");
      return Response.json({ url: "https://storage.invalid/upload", key });
    }
    if (url === "https://storage.invalid/upload") {
      assert.equal(init.body, file);
      uploaded = true;
      return new Response(null, { status: 200 });
    }
    assert.equal(uploaded, true);
    assert.equal(url, "https://app.invalid/api/teams/team/documents");
    assert.deepEqual(JSON.parse(String(init.body)), {
      name: file.name,
      url: key,
      storageType: "S3_PATH",
      numPages: 2,
      type: "pdf",
      contentType: file.type,
      createLink: true,
      fileSize: file.size,
    });
    return Response.json({ id: "doc", links: [{ id: "link" }] });
  });
  assert.deepEqual(await createReviewLink(file, "team", 2), {
    url: "https://share.invalid/view/link",
    analytics: "/documents/doc",
  });
});
