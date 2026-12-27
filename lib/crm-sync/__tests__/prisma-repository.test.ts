import assert from "node:assert/strict";
import test from "node:test";

import { PrismaCrmSyncRepository } from "../prisma-repository";

const teamId = "team-a";
const now = new Date("2026-01-01T00:00:00Z");
const timestamps = { createdAt: now, updatedAt: now };
const patch = {
  encryptedAccessToken: "fixture-ciphertext",
  encryptedRefreshToken: "fixture-refresh-ciphertext",
  scopes: "contacts.read",
  status: "ACTIVE",
  fieldMappingJson: "{}",
} as const;
const connectionData = { teamId, provider: "HUBSPOT", ...patch } as const;
const connection = {
  ...connectionData,
  ...timestamps,
  id: "connection-a",
  version: 1,
};
const endpointData = {
  teamId,
  targetUrl: "https://example.invalid/webhook",
  signingSecretEnc: "fixture-ciphertext",
  eventsJson: '["document.viewed"]',
  active: true,
};
const endpoint = { ...endpointData, ...timestamps, id: "endpoint-a" };
const attemptData = {
  teamId,
  endpointId: endpoint.id,
  eventType: "document.viewed",
  idempotencyKey: "test-delivery-a",
  payloadHash: "fixture-hash",
  status: "DELIVERED",
  httpStatus: 204,
  attemptCount: 1,
  lastError: null,
} as const;
const attempt = { ...attemptData, ...timestamps, id: "delivery-a" };

test("CRM Prisma contracts scope tenant queries, clear revoked credentials and bound delivery history", async () => {
  const calls: [string, unknown][] = [];
  const record =
    <T>(operation: string, result: T) =>
    async (args: Record<string, unknown>) => {
      calls.push([operation, args]);
      return result;
    };
  const revoked = {
    ...connection,
    status: "REVOKED" as const,
    encryptedAccessToken: "",
    encryptedRefreshToken: null,
    version: 2,
  };
  const repository = new PrismaCrmSyncRepository({
    crmConnection: {
      findMany: record("connections", [connection]),
      async findUnique(args) {
        calls.push(["connection", args]);
        const where = args.where as { teamId_provider: { teamId: string } };
        return where.teamId_provider.teamId === teamId ? connection : null;
      },
      upsert: record("upsert", connection),
      update: record("revoke", revoked),
    },
    crmWebhookEndpoint: {
      findMany: record("endpoints", [endpoint]),
      create: record("create endpoint", endpoint),
    },
    crmDeliveryAttempt: {
      findUnique: record("delivery", attempt),
      create: record("create delivery", attempt),
      findMany: record("deliveries", [attempt]),
    },
  });
  const provider = connection.provider;
  assert.deepEqual(await repository.listConnections(teamId), [connection]);
  assert.equal(await repository.findConnection(teamId, provider), connection);
  assert.equal(await repository.upsertConnection(connectionData), connection);
  assert.equal(await repository.revokeConnection("team-b", provider), null);
  assert.equal(await repository.revokeConnection(teamId, provider), revoked);
  assert.deepEqual(await repository.listWebhookEndpoints(teamId), [endpoint]);
  assert.equal(await repository.createWebhookEndpoint(endpointData), endpoint);
  assert.equal(
    await repository.findDeliveryByIdempotencyKey(attempt.idempotencyKey),
    attempt,
  );
  assert.equal(await repository.createDeliveryAttempt(attemptData), attempt);
  assert.deepEqual(await repository.listDeliveryAttempts(teamId), [attempt]);
  assert.deepEqual(await repository.listDeliveryAttempts(teamId, 5), [attempt]);

  const key = (id: string) => ({ teamId_provider: { teamId: id, provider } });
  const ordered = { where: { teamId }, orderBy: { createdAt: "desc" } };
  assert.deepEqual(calls, [
    ["connections", ordered],
    ["connection", { where: key(teamId) }],
    [
      "upsert",
      {
        where: key(teamId),
        create: { ...connectionData, version: 1 },
        update: { ...patch, version: { increment: 1 } },
      },
    ],
    ["connection", { where: key("team-b") }],
    ["connection", { where: key(teamId) }],
    [
      "revoke",
      {
        where: key(teamId),
        data: {
          status: "REVOKED",
          encryptedAccessToken: "",
          encryptedRefreshToken: null,
          version: { increment: 1 },
        },
      },
    ],
    ["endpoints", ordered],
    ["create endpoint", { data: endpointData }],
    ["delivery", { where: { idempotencyKey: attempt.idempotencyKey } }],
    ["create delivery", { data: attemptData }],
    ["deliveries", { ...ordered, take: 50 }],
    ["deliveries", { ...ordered, take: 5 }],
  ]);
});
