import assert from "node:assert/strict";
import test from "node:test";

import { normalizeTokenScopes, tokenHasScope } from "./scopes";

test("normalizes supported OAuth token presets without broadening malformed requests", () => {
  assert.deepEqual(
    normalizeTokenScopes("documents.read, links.write documents.read"),
    ["documents.read", "links.write"],
  );
  assert.deepEqual(normalizeTokenScopes(["full-access"]), ["apis.all"]);
  assert.deepEqual(normalizeTokenScopes(["apis.read", "links.write"]), [
    "apis.read",
  ]);
  assert.equal(normalizeTokenScopes(["apis.all", "unknown.read"]), null);
  assert.equal(normalizeTokenScopes(["apis.all", {}]), null);
  assert.equal(normalizeTokenScopes([]), null);
});

test("grants only the requested resource operations", () => {
  assert.equal(tokenHasScope("apis.read", "visitors.read"), true);
  assert.equal(tokenHasScope("apis.read", "documents.write"), false);
  assert.equal(tokenHasScope("documents.write", "documents.read"), true);
  assert.equal(tokenHasScope("documents.write", "links.read"), false);
  assert.equal(tokenHasScope("documents.read", "documents.write"), false);
  assert.equal(tokenHasScope(null, "documents.read"), false);
});
