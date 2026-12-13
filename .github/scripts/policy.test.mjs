import assert from "node:assert/strict";
import test from "node:test";

import { checkDatabase, selectTests } from "./policy.mjs";

test("discovers new suites anywhere, including route groups and database tests", () => {
  const suites = [
    "app/(ee)/[id]/route.spec.ts",
    "components/shared.test.tsx",
    "lib/intent/intent-delivery.verify.ts",
    "tests/db.test.cjs",
  ];
  assert.deepEqual(
    selectTests(
      [...suites, "lib/route.ts", "tests/a.test.ts.bak"],
      ["README.md"],
    ),
    suites,
  );
  assert.deepEqual(
    selectTests(suites, ["app/(ee)/[id]/route.ts", suites[0]]),
    suites,
  );
});

test("rejects untested code and migrations even if a test was deleted", () => {
  for (const path of [
    "app/api/views/route.ts",
    "components/view.tsx",
    "prisma/schema/item.prisma",
    "prisma/migrations/1/migration.sql",
  ]) {
    assert.throws(
      () => selectTests(["lib/other.test.ts"], [path, "lib/removed.test.ts"]),
      /without a new or updated regression test/,
    );
  }
  assert.throws(() => selectTests(["README.md"]), /No regression tests/);
});

test("rejects unsafe databases before any migration or test can run", () => {
  const safe = "postgresql://ci:local@127.0.0.1:5432/paper_test";
  checkDatabase(safe, safe);
  for (const url of [
    undefined,
    "postgresql://remote.invalid/paper_test",
    "postgresql://localhost/production",
    "postgresql://localhost/paper_test?host=remote.invalid",
    "https://localhost/paper_test",
  ]) {
    assert.throws(() => checkDatabase(url, url));
    assert.throws(() => checkDatabase(safe, url));
  }
});
