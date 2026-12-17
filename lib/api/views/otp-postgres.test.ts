import { PrismaClient } from "@prisma/client";
import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import test from "node:test";

import { consumeViewerOtp } from "./consume-viewer-otp";

test("PostgreSQL redeems a viewer token exactly once under simultaneous requests", async (t) => {
  const url = new URL(
    process.env.POSTGRES_PRISMA_URL ?? "postgresql://invalid",
  );
  assert.ok(
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
      url.pathname.endsWith("_test"),
  );
  const db = new PrismaClient();
  const identifier = "otp:" + randomUUID();
  const token = String(randomInt(100000, 1000000));
  const store = db.verificationToken;
  t.after(async () => {
    try {
      await store.deleteMany({ where: { identifier } });
    } finally {
      await db.$disconnect();
    }
  });
  await store.create({
    data: { identifier, token, expires: new Date(Date.now() + 60000) },
  });
  const redeem = () => consumeViewerOtp(store, identifier, token);
  assert.equal(await consumeViewerOtp(store, identifier, "000000"), false);
  const results = await Promise.all(Array.from({ length: 8 }, redeem));
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(await store.count({ where: { identifier } }), 0);
  assert.equal(await redeem(), false);
  await store.create({
    data: { identifier, token, expires: new Date(Date.now() - 60000) },
  });
  assert.equal(await redeem(), false);
  assert.equal(await store.count({ where: { identifier } }), 1);
});
