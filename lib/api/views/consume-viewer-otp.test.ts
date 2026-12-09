import assert from "node:assert/strict";
import test from "node:test";

import { consumeViewerOtp } from "./consume-viewer-otp";

function createStore(expires = new Date("2999-01-01T00:00:00Z")) {
  const record = { identifier: "otp:link:viewer@example.com", token: "012345" };
  let remaining = true;
  let calls = 0;
  const store: Parameters<typeof consumeViewerOtp>[0] = {
    async deleteMany({ where }) {
      calls++;
      if (
        !remaining ||
        where.identifier !== record.identifier ||
        where.token !== record.token ||
        expires <= where.expires.gt
      ) {
        return { count: 0 };
      }
      remaining = false;
      return { count: 1 };
    },
  };

  return { store, record, calls: () => calls };
}

test("only one concurrent request can redeem a matching code", async () => {
  const { store, record } = createStore();
  const results = await Promise.all([
    consumeViewerOtp(store, record.identifier, record.token),
    consumeViewerOtp(store, record.identifier, record.token),
  ]);
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(
    await consumeViewerOtp(store, record.identifier, record.token),
    false,
  );
});

test("rejects expired, mismatched, and non-string codes", async () => {
  const { store, record, calls } = createStore();
  assert.equal(
    await consumeViewerOtp(store, record.identifier, { not: "" }),
    false,
  );
  assert.equal(
    await consumeViewerOtp(store, record.identifier, " 012345"),
    false,
  );
  assert.equal(calls(), 0);
  assert.equal(
    await consumeViewerOtp(store, "otp:other:viewer@example.com", record.token),
    false,
  );
  assert.equal(
    await consumeViewerOtp(store, record.identifier, "543210"),
    false,
  );
  const expired = createStore(new Date(0));
  assert.equal(
    await consumeViewerOtp(expired.store, record.identifier, record.token),
    false,
  );
  assert.equal(
    await consumeViewerOtp(store, record.identifier, record.token),
    true,
  );
});
