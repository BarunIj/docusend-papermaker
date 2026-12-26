import assert from "node:assert/strict";
import test from "node:test";

import { PrismaUsageMeteringRepository } from "../prisma-repository";

const now = new Date("2026-01-01");
const teamId = "team-test";
const initial = {
  id: "quota-1",
  teamId,
  planTier: "PRO",
  billingProvider: null,
  externalSubId: null,
  linksUsed: 0,
  documentsUsed: 0,
  dataroomsUsed: 0,
  aiCreditsUsed: 0,
  version: 1,
  createdAt: now,
  updatedAt: now,
};

type Quota = typeof initial & { planTier: string };
type EventRow = {
  id: string;
  teamId: string;
  metric: string;
  delta: number;
  idempotencyKey: string;
  actorUserId: string | null;
  createdAt: Date;
};
type ReceiptRow = {
  id: string;
  provider: string;
  externalEventId: string;
  teamId: string;
  eventType: string;
  planTierApplied: string | null;
  processedAt: Date;
};
type Counter =
  | "linksUsed"
  | "documentsUsed"
  | "dataroomsUsed"
  | "aiCreditsUsed"
  | "version";
type Patch = Partial<Record<Counter, { increment: number }>> & {
  planTier?: string;
  billingProvider?: string;
  externalSubId?: string | null;
};
function fixture() {
  let quota: Omit<Quota, "billingProvider" | "externalSubId"> & {
    billingProvider: string | null;
    externalSubId: string | null;
  } = initial;
  const events = new Map<string, EventRow>();
  const receipts = new Map<string, ReceiptRow>();
  let writes = 0;
  let transactions = 0;
  const client = {
    async $queryRaw(sql: TemplateStringsArray, key: string) {
      assert.match(sql.join(""), /pg_advisory_xact_lock/);
      assert.ok([teamId, "evt1", "evt2"].includes(key));
      return [];
    },
    teamPlanQuota: {
      async upsert(args: unknown) {
        assert.deepEqual(args, {
          where: { teamId },
          create: { teamId, planTier: "FREE" },
          update: { teamId },
        });
        return quota;
      },
      async update({
        where,
        data,
      }: {
        where: { teamId: string };
        data: Patch;
      }) {
        assert.deepEqual(where, { teamId });
        writes++;
        const { planTier, billingProvider, externalSubId } = data;
        const next = { ...quota };
        for (const counter of [
          "linksUsed",
          "documentsUsed",
          "dataroomsUsed",
          "aiCreditsUsed",
          "version",
        ] as const) {
          next[counter] += data[counter]?.increment ?? 0;
        }
        if (planTier !== undefined) next.planTier = planTier;
        if (billingProvider !== undefined)
          next.billingProvider = billingProvider;
        if (externalSubId !== undefined) next.externalSubId = externalSubId;
        quota = next;
        return quota;
      },
    },
    usageMeterEvent: {
      async findUnique({ where }: { where: { idempotencyKey: string } }) {
        return events.get(where.idempotencyKey) ?? null;
      },
      async create({ data }: { data: Omit<EventRow, "id" | "createdAt"> }) {
        assert.equal(data.teamId, teamId);
        assert.equal(events.has(data.idempotencyKey), false);
        const row = { ...data, id: "event-" + events.size, createdAt: now };
        events.set(row.idempotencyKey, row);
        return row;
      },
    },
    billingWebhookReceipt: {
      async findUnique({ where }: { where: { externalEventId: string } }) {
        return receipts.get(where.externalEventId) ?? null;
      },
      async create({ data }: { data: Omit<ReceiptRow, "id" | "processedAt"> }) {
        assert.equal(data.teamId, teamId);
        assert.equal(receipts.has(data.externalEventId), false);
        const row = {
          ...data,
          id: "receipt-" + receipts.size,
          processedAt: now,
        };
        receipts.set(row.externalEventId, row);
        return row;
      },
    },
    async $transaction<T>(run: (tx: unknown) => Promise<T>) {
      transactions++;
      return run(client);
    },
  };
  return {
    repo: new PrismaUsageMeteringRepository(
      client as unknown as NonNullable<
        ConstructorParameters<typeof PrismaUsageMeteringRepository>[0]
      >,
    ),
    counts: () => ({
      transactions,
      writes,
      events: events.size,
      receipts: receipts.size,
    }),
    seedInvalidQuota: () => {
      quota = { ...quota, planTier: "unknown", billingProvider: "unknown" };
    },
  };
}

test("records the four metrics and increments only unseen events in a batch", async () => {
  const { repo, counts } = fixture();
  assert.deepEqual(await repo.getOrCreateTeamQuota(teamId), initial);
  const increments = [
    { metric: "links", delta: 1, idempotencyKey: "l" },
    { metric: "documents", delta: 2, idempotencyKey: "d" },
    { metric: "datarooms", delta: 3, idempotencyKey: "r" },
    { metric: "aiCredits", delta: 4, idempotencyKey: "a" },
  ] as const;
  const recorded = await repo.recordUsageAndIncrement({
    teamId,
    increments: [...increments],
    actorUserId: "actor-1",
  });
  assert.deepEqual(recorded.quota, {
    ...initial,
    linksUsed: 1,
    documentsUsed: 2,
    dataroomsUsed: 3,
    aiCreditsUsed: 4,
    version: 2,
  });
  assert.equal(recorded.deduplicated, false);
  assert.deepEqual(
    recorded.events.map((x) => [x.metric, x.actorUserId]),
    increments.map((x) => [x.metric, "actor-1"]),
  );
  const replayed = await repo.recordUsageAndIncrement({
    teamId,
    increments: [...increments],
    actorUserId: "actor-1",
  });
  assert.equal(replayed.deduplicated, true);
  assert.deepEqual(replayed.quota, recorded.quota);
  assert.deepEqual(replayed.events, recorded.events);
  const mixed = await repo.recordUsageAndIncrement({
    teamId,
    actorUserId: "actor-1",
    increments: [
      increments[0],
      { metric: "links", delta: 2, idempotencyKey: "l2" },
    ],
  });
  assert.equal(mixed.quota.linksUsed, 3);
  assert.equal(mixed.events[1].actorUserId, "actor-1");
  assert.deepEqual(counts(), {
    transactions: 3,
    writes: 2,
    events: 5,
    receipts: 0,
  });
});

test("stores billing receipts exactly once and retains an existing subscription ID", async () => {
  const { repo, counts, seedInvalidQuota } = fixture();
  seedInvalidQuota();
  const fallback = await repo.getOrCreateTeamQuota(teamId);
  assert.equal(fallback.planTier, "FREE");
  assert.equal(fallback.billingProvider, null);
  const params = {
    provider: "PADDLE",
    externalEventId: "evt1",
    teamId,
    eventType: "subscription.updated",
    planTierApplied: "PRO",
    externalSubId: "sub1",
  } as const;
  assert.equal(await repo.findWebhookReceipt("evt1"), null);
  const paid = await repo.applyBillingWebhookUpdate(params);
  assert.equal(paid.quota.planTier, "PRO");
  assert.equal(paid.quota.billingProvider, "PADDLE");
  assert.equal(paid.quota.externalSubId, "sub1");
  assert.equal(paid.quota.version, 2);
  assert.equal(paid.deduplicated, false);
  assert.deepEqual(await repo.findWebhookReceipt("evt1"), paid.receipt);
  const replay = await repo.applyBillingWebhookUpdate({
    ...params,
    planTierApplied: "FREE",
  });
  assert.deepEqual(replay, { ...paid, deduplicated: true });
  const next = await repo.applyBillingWebhookUpdate({
    ...params,
    externalEventId: "evt2",
    planTierApplied: null,
    externalSubId: null,
  });
  assert.equal(next.receipt.planTierApplied, null);
  assert.equal(next.quota.planTier, "PRO");
  assert.equal(next.quota.externalSubId, "sub1");
  assert.deepEqual(counts(), {
    transactions: 3,
    writes: 2,
    events: 0,
    receipts: 2,
  });
});
