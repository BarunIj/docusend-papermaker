import { writeFileSync } from "node:fs";
import { relative } from "node:path";
import { junit } from "node:test/reporters";

// Node's default exit code allows skipped, cancelled-by-filter and TODO
// cases. Record the actual runner events as well as the readable JUnit log.
async function* capture(source) {
  const files = {},
    coverage = {};
  const cases = [];
  for await (const event of source) {
    const { type, data } = event;
    if (type === "test:summary" && data.file)
      files[relative(process.cwd(), data.file)] = data.counts;
    if (
      type === "test:pass" &&
      (data.skip !== undefined || data.todo !== undefined)
    )
      cases.push(data.name);
    if (type === "test:coverage") {
      for (const file of data.summary.files) {
        coverage[relative(process.cwd(), file.path)] = [
          file.coveredLinePercent,
          file.coveredBranchPercent,
          file.coveredFunctionPercent,
        ];
      }
    }
    yield event;
  }
  writeFileSync(
    process.env.DOCUSEND_TEST_REPORT,
    JSON.stringify({ files, coverage, cases }, null, 2) + "\n",
  );
}

export default async function* evidence(source) {
  yield* junit(capture(source));
}
