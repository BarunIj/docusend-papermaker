import assert from "node:assert/strict";
import test from "node:test";

import {
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  computeHmacSha256Hex,
  createCloudEvent,
  createSseProgressResponse,
  verifyHmacSha256Hex,
} from "../docusend-env";

test("CloudEvents keep supplied metadata and stream the progress frames in order", async () => {
  const input = {
    source: "/tests/fixture",
    type: "document.ready",
    subject: "doc-a",
    data: { pageCount: 2 },
  };
  const event = createCloudEvent(input);
  assert.deepEqual(
    {
      source: event.source,
      type: event.type,
      subject: event.subject,
      data: event.data,
    },
    input,
  );
  assert.equal(event.specversion, "1.0");
  assert.equal(event.datacontenttype, "application/json");
  assert.ok(event.id.length > 0);
  assert.equal(new Date(event.time).toISOString(), event.time);
  const stream = createSseProgressResponse([
    { event: "started", data: { step: 1 } },
    { event: "done", data: { step: 2 } },
  ]);
  assert.equal(stream.status, 200);
  assert.equal(
    stream.headers.get("content-type"),
    "text/event-stream; charset=utf-8",
  );
  assert.equal(stream.headers.get("cache-control"), "no-store");
  assert.equal(
    await stream.text(),
    'event: started\ndata: {"step":1}\n\nevent: done\ndata: {"step":2}\n\n',
  );
});

test("circuit breaker expires, isolates, and resets tenant failures", () => {
  const breaker = new TenantSlidingWindowCircuitBreaker(2, 100, 25);
  assert.equal(breaker.recordFailure("a", 1000), false);
  assert.equal(breaker.recordFailure("a", 1101), false);
  assert.equal(breaker.recordFailure("a", 1102), true);
  assert.equal(breaker.isOpen("a", 1126), true);
  assert.equal(breaker.isOpen("b", 1126), false);
  assert.equal(breaker.isOpen("a", 1127), false);
  assert.equal(breaker.recordFailure("a", 1128), true);
  breaker.recordSuccess("a");
  assert.equal(breaker.recordFailure("a", 1129), false);
  assert.equal(breaker.recordFailure("a", 1130), true);
  breaker.reset("b");
  assert.equal(breaker.isOpen("a", 1130), true);
  breaker.reset();
  assert.equal(breaker.isOpen("a", 1130), false);
});

test("token buckets bound consumption and refill without touching another tenant", () => {
  const limiter = new TenantTokenBucketRateLimiter(2, 1);
  assert.deepEqual(limiter.consume("a", 2, 1000), {
    allowed: true,
    remaining: 0,
    retryAfterSec: 0,
  });
  assert.deepEqual(limiter.consume("a", 1, 1500), {
    allowed: false,
    remaining: 0,
    retryAfterSec: 1,
  });
  assert.deepEqual(limiter.consume("a", 1, 2000), {
    allowed: true,
    remaining: 0,
    retryAfterSec: 0,
  });
  assert.deepEqual(limiter.consume("b", 1, 2000), {
    allowed: true,
    remaining: 1,
    retryAfterSec: 0,
  });
  limiter.reset("b");
  assert.equal(limiter.consume("b", 2, 2000).allowed, true);
  assert.equal(limiter.consume("a", 1, 2000).allowed, false);
  limiter.reset();
  assert.equal(limiter.consume("a", 2, 2000).allowed, true);
});

test("CloudEvent and SSE framing preserve event boundaries and signed bytes", async () => {
  const args = {
    type: "document.viewed",
    source: "/teams/a",
    subject: "deck",
    data: { title: "one\nevent: forged" },
  };
  const event = createCloudEvent(args);
  assert.notEqual(createCloudEvent(args).id, event.id);
  assert.equal(event.specversion, "1.0");
  const payload = JSON.stringify(event);
  const mac = computeHmacSha256Hex(payload, "boundary");
  assert.equal(verifyHmacSha256Hex(payload, mac, "boundary"), true);
  assert.equal(verifyHmacSha256Hex(payload + " ", mac, "boundary"), false);
  assert.equal(verifyHmacSha256Hex(payload, "bad", "boundary"), false);
  const response = createSseProgressResponse([
    { event: args.type, data: args.data },
  ]);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(
    await response.text(),
    "event: document.viewed\ndata: " + JSON.stringify(args.data) + "\n\n",
  );
  assert.throws(
    () => createSseProgressResponse([{ event: "bad\nevent", data: {} }]),
    TypeError,
  );
});

test("local protection isolates tenant budgets across clock skew, retries and breaker recovery", () => {
  const bucket = new TenantTokenBucketRateLimiter(3, 1);
  assert.throws(() => bucket.consume("a", -1), RangeError);
  assert.equal(bucket.consume("a", 3, 1000).remaining, 0);
  assert.equal(bucket.consume("a", 1, 0).allowed, false);
  assert.equal(bucket.consume("a", 2, 1500).retryAfterSec, 2);
  assert.equal(bucket.consume("b", 3, 1500).allowed, true);
  assert.equal(bucket.consume("a", 1, 2000).allowed, true);
  bucket.reset("a");
  assert.equal(bucket.consume("a", 3, 2000).allowed, true);
  bucket.reset();
  assert.equal(bucket.consume("b", 3, 2000).allowed, true);
  const breaker = new TenantSlidingWindowCircuitBreaker(2, 100, 50);
  assert.equal(breaker.recordFailure("a", 1), false);
  assert.equal(breaker.recordFailure("a", 102), false);
  assert.equal(breaker.recordFailure("a", 103), true);
  assert.equal(breaker.isOpen("a", 152), true);
  assert.equal(breaker.isOpen("b", 152), false);
  assert.equal(breaker.isOpen("a", 153), false);
  breaker.recordSuccess("a");
  assert.equal(breaker.recordFailure("a", 154), false);
  breaker.reset("a");
  assert.equal(breaker.recordFailure("a", 155), false);
  breaker.reset();
  assert.equal(breaker.recordFailure("a", 156), false);
});
