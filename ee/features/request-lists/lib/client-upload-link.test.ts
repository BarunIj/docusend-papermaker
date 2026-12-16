import assert from "node:assert/strict";
import test from "node:test";

import {
  buildClientUploadLink,
  getClientUploadRequestId,
} from "./client-upload-link";

test("builds the upload deep link on the chosen custom domain", () => {
  const url = new URL(
    buildClientUploadLink(
      "https://portal.example.test/client?lang=en",
      "ck_task-1",
    ),
  );
  assert.equal(url.origin, "https://portal.example.test");
  assert.equal(url.pathname, "/client");
  assert.deepEqual(
    [...url.searchParams],
    [
      ["lang", "en"],
      ["request", "ck_task-1"],
    ],
  );
  assert.equal(
    getClientUploadRequestId(url.searchParams.get("request")),
    "ck_task-1",
  );
});

test("ignores ambiguous or invalid request identifiers", () => {
  for (const id of [
    undefined,
    "",
    ["one", "two"],
    "../another-room",
    "x".repeat(129),
  ]) {
    assert.equal(getClientUploadRequestId(id), null);
  }
});
