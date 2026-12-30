// One operator-configured HTTPS destination per team. Only invalidations cross
// this boundary. Subscribers must re-read current authority before acting.
const { createHash, createHmac, randomUUID } = require("node:crypto");
const {
  GRANULAR_REBAC_EVENT_TYPE,
  GRANULAR_REBAC_EVENT_SOURCE,
} = require("../lib/granular-rebac/types");
const { verified } = require("../lib/workspace-operations/proof");

function event(row) {
  const {
    id,
    teamId,
    policyKey,
    target,
    revision,
    actorId,
    trace,
    auditChecksum,
  } = row;
  verified("rebac-notice", {
    id,
    teamId,
    policyKey,
    target,
    revision,
    actorId,
    trace,
    auditChecksum,
  });
  return {
    specversion: "1.0",
    id,
    type: GRANULAR_REBAC_EVENT_TYPE,
    source: GRANULAR_REBAC_EVENT_SOURCE,
    time: row.createdAt.toISOString(),
    subject: target,
    datacontenttype: "application/json",
    data: {
      schemaVersion: 1,
      teamId,
      actorId,
      trace,
      revision,
      sequence: row.seq.toString(),
    },
  };
}

async function deliver(db, config) {
  const first = await sendBatch(db, config, 500);
  if (!first.more) return first.count;
  // A retried batch must keep its original body and idempotency key. Only
  // claim new notices after its receipt commits, within the same 500-row cap.
  const fresh = await sendBatch(db, config, 500 - first.count, true);
  return first.count + fresh.count;
}

async function sendBatch(
  db,
  { teamId, url, secret, send = fetch, now = Date.now },
  limit,
  freshOnly = false,
) {
  const dest = new URL(url);
  if (
    typeof teamId !== "string" ||
    !teamId.trim() ||
    typeof secret !== "string" ||
    secret.length < 32 ||
    dest.protocol !== "https:" ||
    dest.username ||
    dest.password ||
    dest.hash ||
    dest.search
  )
    throw Error("Invalid ReBAC target");
  const lease = randomUUID();
  const held = { teamId, lease, receipt: null, deadAt: null };
  const { batch, more } = await db.$transaction(async (tx) => {
    // Serialize claim only. Never hold a transaction across delivery. An
    // outstanding lease or a cooling-down head blocks this tenant alone.
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${"rebac:" + teamId},0))`;
    // Count expired claims too. A crash after sending the eighth request
    // must not create a ninth attempt outside the replay procedure.
    await tx.granularRebacDelivery.updateMany({
      where: {
        teamId,
        receipt: null,
        deadAt: null,
        attempts: { gte: 8 },
        nextAt: { lte: new Date(now()) },
      },
      data: { deadAt: new Date(now()), lease: null },
    });
    const rows = await tx.granularRebacDelivery.findMany({
      where: { teamId, receipt: null, deadAt: null },
      orderBy: { seq: "asc" },
      take: limit,
    });
    const batch = [];
    let more = false;
    for (const row of rows) {
      if (row.nextAt.getTime() > now() || (freshOnly && row.attempts !== 0))
        break;
      // A worker may have lost the reply, or crashed before recording it.
      // Preserve that claim's boundary across both backoff and lease expiry.
      if (
        row.attempts !== rows[0].attempts ||
        (row.attempts > 0 &&
          (row.lease !== rows[0].lease || +row.nextAt !== +rows[0].nextAt))
      ) {
        more = row.attempts === 0;
        break;
      }
      batch.push(row);
    }
    if (batch.length)
      await tx.granularRebacDelivery.updateMany({
        where: { teamId, id: { in: batch.map((r) => r.id) } },
        data: {
          lease,
          nextAt: new Date(now() + 30000),
          attempts: { increment: 1 },
        },
      });
    return { batch, more };
  });
  if (!batch.length) return { count: 0, more: false };
  let receipt;
  try {
    const body = JSON.stringify(batch.map(event));
    const timestamp = String(now());
    const digest = createHash("sha256").update(body).digest("hex");
    const signature = createHmac("sha256", secret)
      .update(timestamp + "." + body)
      .digest("hex");
    const response = await send(dest, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      headers: {
        "content-type": "application/cloudevents-batch+json",
        "idempotency-key": digest,
        "x-rebac-timestamp": timestamp,
        "x-rebac-signature": signature,
      },
      body,
    });
    await response.body?.cancel();
    if (!response.ok || response.headers.get("x-rebac-receipt") !== digest)
      throw Error("Missing acknowledgement");
    receipt = digest;
  } catch {
    // Exponential jitter and a two-minute open interval after five failures.
    const attempt = batch[0].attempts + 1;
    const delay = Math.max(
      attempt >= 5 ? 120000 : 0,
      Math.round(500 * 2 ** Math.min(attempt, 8) * (0.5 + Math.random())),
    );
    await db.$transaction([
      db.granularRebacDelivery.updateMany({
        where: { ...held, attempts: { gte: 8 } },
        data: { deadAt: new Date(now()), lease: null },
      }),
      db.granularRebacDelivery.updateMany({
        where: held,
        data: { nextAt: new Date(now() + delay), lease: null },
      }),
    ]);
    throw Error("Delivery remains unacknowledged");
  }
  // The digest acknowledges the entire batch. A lost or expired lease for
  // even one row invalidates the entire local receipt.
  return db.$transaction(async (tx) => {
    const result = await tx.granularRebacDelivery.updateMany({
      where: { ...held, nextAt: { gt: new Date(now()) } },
      data: { receipt, lease: null },
    });
    if (result.count !== batch.length) throw Error("Lease expired");
    return { count: result.count, more };
  });
}
async function replay(db, teamId, id) {
  if (
    typeof teamId !== "string" ||
    !teamId.trim() ||
    typeof id !== "string" ||
    !id.trim()
  )
    return 0;
  const { count } = await db.granularRebacDelivery.updateMany({
    where: { teamId, id, deadAt: { not: null }, receipt: null, lease: null },
    data: { deadAt: null, attempts: 0, nextAt: new Date() },
  });
  return count;
}
module.exports = { deliver, replay };
if (require.main === module) {
  const { PrismaClient } = require("@prisma/client");
  const db = new PrismaClient();
  const teamId = process.env.REBAC_TEAM_ID;
  async function run() {
    if (!teamId) throw Error("Missing team");
    if (process.argv[2] === "replay") {
      if (!process.argv[3] || !(await replay(db, teamId, process.argv[3])))
        throw Error("No matching dead letter");
      return;
    }
    for (let i = 0; i < 20; i++) {
      const n = await deliver(db, {
        teamId,
        url: process.env.REBAC_WEBHOOK_URL,
        secret: process.env.REBAC_WEBHOOK_SECRET,
      });
      if (n < 500) break;
    }
  }
  run()
    .catch(() => {
      console.error("ReBAC dispatch failed");
      process.exitCode = 1;
    })
    .finally(() => db.$disconnect());
}
