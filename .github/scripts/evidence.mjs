import { relative } from "node:path";

// Node's default exit code allows skipped, cancelled-by-filter and TODO
// cases. Record the actual runner events as well as the readable JUnit log.
export default async function* evidence(source) {
  const files = {},
    coverage = {};
  const cases = [];
  for await (const { type, data } of source) {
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
  }
  yield JSON.stringify({ files, coverage, cases }, null, 2) + "\n";
}
