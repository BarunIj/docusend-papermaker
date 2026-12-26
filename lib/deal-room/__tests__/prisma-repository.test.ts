import assert from "node:assert/strict";
import test from "node:test";

import { PrismaDealRoomRepository } from "../prisma-repository";

test("deal room Prisma maps packages, scopes session changes and preserves idempotency keys", async () => {
  const now = new Date("2026-01-01T00:00:00Z");
  const teamId = "team-a";
  const slug = "sample-room";
  const dealRoomId = "room-a";
  const buyerEmail = "buyer@example.invalid";
  const fields = {
    teamId,
    slug,
    title: "Sample",
    currency: "USD",
    documensoTemplateId: null,
    stripeAccountId: null,
    calComBookingUrl: null,
  };
  const packageOption = {
    id: "base",
    name: "Base",
    description: "Base package",
    priceCents: 10000,
    depositPercent: 50,
    deliverables: ["Draft"],
  };
  const packagesJson = JSON.stringify([packageOption]);
  const roomRow = {
    ...fields,
    id: dealRoomId,
    packagesJson,
    active: true,
    version: 1,
    createdAt: now,
    updatedAt: now,
  };
  const sessionData = {
    dealRoomId,
    teamId,
    buyerEmail,
    buyerName: null,
    stage: "VIEWED" as const,
    selectedPackageId: null,
    quotedAmountCents: null,
    signatureEnvelopeId: null,
    signedAt: null,
    paymentIntentId: null,
    paidAt: null,
    bookingId: null,
    bookedAt: null,
    version: 1,
  };
  const session = {
    ...sessionData,
    id: "session-a",
    createdAt: now,
    updatedAt: now,
  };
  const fresh = {
    ...session,
    stage: "SELECTED" as const,
    selectedPackageId: "base",
    version: 2,
  };
  const event = {
    sessionId: session.id,
    teamId,
    fromStage: "VIEWED" as const,
    toStage: "SELECTED" as const,
    idempotencyKey: "fixture-stage-event",
    metadataJson: "{}",
  };
  const eventRow = { ...event, id: "event-a", createdAt: now };
  const reads: unknown[] = [];
  const writes: unknown[] = [];
  const scope = { id: session.id, teamId, dealRoomId };
  const client = {
    dealRoom: {
      async create(args: unknown) {
        assert.deepEqual(args, { data: { ...fields, packagesJson } });
        return roomRow;
      },
      async findMany(args: unknown) {
        assert.deepEqual(args, {
          where: { teamId },
          orderBy: { createdAt: "desc" },
        });
        return [roomRow];
      },
      async findUnique({ where }: { where: { slug: string } }) {
        return where.slug === slug ? roomRow : null;
      },
    },
    dealRoomSession: {
      async create(args: unknown) {
        assert.deepEqual(args, { data: sessionData });
        return session;
      },
      async updateMany(args: {
        where: typeof scope & { version: number };
        data: unknown;
      }) {
        writes.push(args);
        return {
          count:
            args.where.teamId === teamId && args.where.version === 1 ? 1 : 0,
        };
      },
      async findUnique({
        where,
      }: {
        where: {
          id?: string;
          dealRoomId_buyerEmail?: { dealRoomId: string; buyerEmail: string };
        };
      }) {
        reads.push(where);
        if (where.id) return fresh;
        return where.dealRoomId_buyerEmail?.buyerEmail === buyerEmail
          ? session
          : null;
      },
    },
    dealRoomStageEvent: {
      async findUnique({ where }: { where: { idempotencyKey: string } }) {
        return where.idempotencyKey === event.idempotencyKey ? eventRow : null;
      },
      async create(args: unknown) {
        assert.deepEqual(args, { data: event });
        return eventRow;
      },
    },
  };
  // Exercise the real adapter without a networked database; the fixture checks
  // its Prisma query objects and simulates the compare-and-set result.
  type Client = NonNullable<
    ConstructorParameters<typeof PrismaDealRoomRepository>[0]
  >;
  const repository = new PrismaDealRoomRepository(client as unknown as Client);
  assert.deepEqual(
    (await repository.createDealRoom({ ...fields, packages: [packageOption] }))
      .packages,
    [packageOption],
  );
  assert.deepEqual((await repository.listDealRoomsByTeam(teamId))[0].packages, [
    packageOption,
  ]);
  assert.equal((await repository.findDealRoomBySlug(slug))?.id, dealRoomId);
  assert.equal(await repository.findDealRoomBySlug("missing"), null);
  assert.deepEqual(await repository.upsertSession(sessionData), session);
  assert.deepEqual(
    await repository.findSession(dealRoomId, buyerEmail),
    session,
  );
  assert.equal(
    await repository.findSession(dealRoomId, "other@example.invalid"),
    null,
  );
  const selection = {
    ...sessionData,
    id: session.id,
    stage: "SELECTED" as const,
    selectedPackageId: "base",
  };
  assert.equal(
    await repository.upsertSession({ ...selection, expectedVersion: 0 }),
    null,
  );
  assert.equal(
    await repository.upsertSession({ ...selection, teamId: "team-b" }),
    null,
  );
  assert.deepEqual(await repository.upsertSession(selection), fresh);
  assert.deepEqual(reads, [
    { dealRoomId_buyerEmail: { dealRoomId, buyerEmail } },
    {
      dealRoomId_buyerEmail: {
        dealRoomId,
        buyerEmail: "other@example.invalid",
      },
    },
    scope,
  ]);
  assert.deepEqual(writes, [
    {
      where: { ...scope, version: 0 },
      data: {
        buyerName: null,
        stage: "SELECTED",
        selectedPackageId: "base",
        quotedAmountCents: null,
        signatureEnvelopeId: null,
        signedAt: null,
        paymentIntentId: null,
        paidAt: null,
        bookingId: null,
        bookedAt: null,
        version: 1,
      },
    },
    {
      where: { ...scope, teamId: "team-b", version: 1 },
      data: {
        buyerName: null,
        stage: "SELECTED",
        selectedPackageId: "base",
        quotedAmountCents: null,
        signatureEnvelopeId: null,
        signedAt: null,
        paymentIntentId: null,
        paidAt: null,
        bookingId: null,
        bookedAt: null,
        version: 2,
      },
    },
    {
      where: { ...scope, version: 1 },
      data: {
        buyerName: null,
        stage: "SELECTED",
        selectedPackageId: "base",
        quotedAmountCents: null,
        signatureEnvelopeId: null,
        signedAt: null,
        paymentIntentId: null,
        paidAt: null,
        bookingId: null,
        bookedAt: null,
        version: 2,
      },
    },
  ]);
  assert.deepEqual(await repository.recordStageEvent(event), eventRow);
  assert.deepEqual(
    await repository.findStageEventByKey(event.idempotencyKey),
    eventRow,
  );
  assert.equal(await repository.findStageEventByKey("missing"), null);
});
