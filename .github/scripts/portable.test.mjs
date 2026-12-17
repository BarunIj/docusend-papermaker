import assert from "node:assert/strict";
import test from "node:test";

import { parseCsv, stringifyCsv } from "../../lib/utils/csv-parse.ts";
import { videoProcessingMode } from "../../lib/video/processing-plan.ts";

test("CRM CSV round trips Unicode, quotes and embedded newlines and neutralizes formula cells", () => {
  const input = { Name: '商談, "A"\r\nB', Email: "=1+1", Score: 75 };
  const data = stringifyCsv(["Name", "Email", "Score"], [input]);
  assert.match(data, /Score\r\n/);
  assert.ok(data.endsWith("\r\n"));
  const { rows } = parseCsv(data);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].Name, input.Name);
  assert.equal(rows[0].Email, "'=1+1");
  assert.equal(rows[0].Score, "75");
  assert.equal(parseCsv("\uFEFFa,b\n1,2\n").rows[0].b, "2");
});

test("platform media dispatch tolerates parameterized and mixed-case content types", () => {
  assert.equal(
    videoProcessingMode({
      type: "video",
      contentType: "VIDEO/MP4; codecs=avc1",
    }),
    videoProcessingMode({ type: "video", contentType: "video/mp4" }),
  );
  assert.ok(videoProcessingMode({ type: "video", contentType: "video/mp4" }));
  assert.equal(
    videoProcessingMode({ type: "pdf", contentType: "video/mp4" }),
    null,
  );
});
