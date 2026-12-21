import assert from "node:assert/strict";
import test from "node:test";

import {
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  createCloudEvent,
  createSseProgressResponse,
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
