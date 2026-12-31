const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");

// A workspace with node_modules installed can render PDFs even if the
// deployed function would be missing the native import or its WASM file.
module.exports = function checkPdfRuntime(...routes) {
  test(`MuPDF is packaged for both ${routes[0]} endpoints`, () => {
    for (const route of routes) {
      const dir = resolve(".next/server/app/api/v2/docusend_papermaker", route);
      const trace = JSON.parse(
        readFileSync(resolve(dir, "route.js.nft.json"), "utf8"),
      );
      const files = new Set(trace.files.map((file) => resolve(dir, file)));
      for (const asset of [
        "package.json",
        "dist/mupdf.js",
        "dist/mupdf-wasm.js",
        "dist/mupdf-wasm.wasm",
      ]) {
        assert.ok(
          files.has(resolve("node_modules/mupdf", asset)),
          `${route} did not trace mupdf/${asset}`,
        );
      }
    }
  });
};
