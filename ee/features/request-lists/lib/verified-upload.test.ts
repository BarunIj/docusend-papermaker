import assert from "node:assert/strict";
import test from "node:test";

import { isScopedUploadKey, matchesCompletedUpload } from "./verified-upload";

test("accepts only the team's TUS object paths", () => {
  const id = "doc_123ABCxyz";
  assert.equal(isScopedUploadKey(`team-a/${id}/file.pdf`, "team-a"), true);
  for (const key of [
    `team-b/${id}/file.pdf`,
    `team-a-other/${id}/file.pdf`,
    `team-a/${id}/../file.pdf`,
    `team-a/${id}/..`,
    `team-a/${id}/back\\slash.pdf`,
    "team-a/view_123/file.pdf",
  ]) {
    assert.equal(isScopedUploadKey(key, "team-a"), false);
  }
});

test("requires every completed TUS metadata binding", () => {
  const context = {
    teamId: "team-a",
    taskId: "task-a",
    viewerId: "viewer-a",
    linkId: "link-a",
    dataroomId: "room-a",
  };
  const metadata = {
    "task-id": context.taskId,
    "viewer-id": context.viewerId,
    "link-id": context.linkId,
    "dataroom-id": context.dataroomId,
  };
  assert.equal(matchesCompletedUpload(undefined, context), false);
  assert.equal(matchesCompletedUpload(metadata, context), true);
  for (const key of Object.keys(metadata)) {
    assert.equal(
      matchesCompletedUpload({ ...metadata, [key]: "other" }, context),
      false,
    );
  }
});
