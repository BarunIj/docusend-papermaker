import type { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import {
  computeHmacSha256Hex,
  resolveSigningSecret,
} from "@/lib/api/v2/docusend-env";
import prisma from "@/lib/prisma";
import {
  type Input,
  type Mutation,
  OperationError,
  type Workspace,
} from "@/lib/workspace-operations/endpoint";

import {
  computeOutboxAuditChecksum,
  verifyOutboxAuditChecksum,
} from "./crypto";
import { computeExponentialJitterBackoff } from "./service";
import { CLOUDEVENTS_OUTBOX_EVENT_TYPE } from "./types";

const config = z
  .array(
    z
      .object({
        name: z.string().regex(/^[a-z0-9_-]{1,40}$/),
        url: z
          .string()
          .url()
          .refine((s) => {
            const u = new URL(s);
            return (
              u.protocol === "https:" &&
              !u.username &&
              !u.password &&
              // URL.hash is empty for a trailing #, which fetch strips too.
              !u.href.includes("#")
            );
          }),
      })
      .strict(),
  )
  .max(8);
function consumers() {
  let targets: z.infer<typeof config>;
  try {
    targets = config.parse(
      JSON.parse(process.env.DOCUSEND_WORKFLOW_TARGETS ?? "[]"),
    );
  } catch {
    throw new OperationError(503, "INVALID_CONSUMER_CONFIGURATION");
  }
  if (
    new Set(targets.map((c) => c.name)).size !== targets.length ||
    // The fetch client normalizes host case, default ports, and dot segments.
    // Compare the same destinations here to avoid duplicate side effects.
    new Set(targets.map((c) => new URL(c.url).href)).size !== targets.length
  )
    throw new OperationError(503, "DUPLICATE_CONSUMER");
  return targets;
}
const secret = () =>
  resolveSigningSecret(["DOCUSEND_CLOUDEVENTS_SIGNING_SECRET"]);

export async function publishLink(
  tx: Prisma.TransactionClient,
  teamId: string,
  userId: string,
  linkId: string,
  key: string,
) {
  const destinations = consumers();
  if (!destinations.length)
    throw new OperationError(503, "NO_WORKFLOW_TARGETS");
  const id = randomUUID();
  const payloadJson = {
    teamId,
    linkId,
    resourceVersion: 1,
    actor: userId,
    trace: id,
  };
  const data = {
    teamId,
    idempotencyKey: key,
    eventType: CLOUDEVENTS_OUTBOX_EVENT_TYPE,
    source: "/teams/" + teamId,
    subject: "links/" + linkId,
    payloadJson,
  };
  return tx.cloudEventsOutbox.create({
    data: {
      ...data,
      id,
      createdByUserId: userId,
      auditChecksum: computeOutboxAuditChecksum(data, secret()),
      deliveries: { create: destinations.map((c) => ({ consumer: c.name })) },
    },
  });
}
export async function read({ tx, teamId, userId }: Workspace, query: Input) {
  z.object({}).strict().parse(query);
  const links = await tx.link.findMany({
    where: {
      teamId,
      ownerId: userId,
      OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      isArchived: false,
      deletedAt: null,
      documentId: { not: null },
    },
    select: { id: true, name: true },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  const items = await tx.cloudEventsOutbox.findMany({
    where: { teamId },
    select: {
      id: true,
      subject: true,
      status: true,
      version: true,
      deliveries: { select: { consumer: true, status: true, attempt: true } },
    },
    take: 50,
    orderBy: { createdAt: "desc" },
  });
  return { links, items, configured: consumers().length > 0 };
}
export async function write(
  { tx, teamId, userId, method, key }: Mutation,
  input: Input,
) {
  if (method === "POST") {
    const { linkId } = z
      .object({ linkId: z.string().min(1).max(128) })
      .strict()
      .parse(input);
    const link = await tx.link.findFirst({
      where: {
        teamId,
        id: linkId,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        ownerId: userId,
        isArchived: false,
        deletedAt: null,
        documentId: { not: null },
      },
    });
    if (!link) throw new OperationError(404, "LINK_UNAVAILABLE");
    const event = await publishLink(
      tx,
      teamId,
      userId,
      link.id,
      "manual:" + key,
    );
    return { target: event.id, revision: event.version };
  }
  if (method !== "PATCH") throw new OperationError(405, "REPLAY_ONLY");
  const { id, version } = z
    .object({ id: z.string().uuid(), version: z.number().int().positive() })
    .strict()
    .parse(input);
  const event = await tx.cloudEventsOutbox.updateMany({
    where: { id, teamId, version, status: "DEAD_LETTER" },
    data: { status: "PENDING", version: { increment: 1 } },
  });
  if (event.count !== 1) throw new OperationError(409, "NOT_REPLAYABLE");
  await tx.outboxDelivery.updateMany({
    where: { eventId: id, status: "DEAD_LETTER" },
    data: { status: "PENDING", attempt: 0, due: new Date(), lease: null },
  });
  return { target: id, revision: version + 1 };
}

// Claim with compare-and-set. Never hold a transaction while awaiting a receiver.
export async function deliverOne(now = new Date(), transport = fetch) {
  const targets = consumers();
  const signingKey = secret();
  const due = { due: { lte: now }, status: { in: ["PENDING", "IN_FLIGHT"] } };
  const next = await prisma.outboxDelivery.findFirst({
    where: due,
    orderBy: [{ due: "asc" }, { eventId: "asc" }, { consumer: "asc" }],
    include: { event: true },
  });
  if (!next) return false;
  const { event, consumer, eventId } = next;
  const lease = randomUUID();
  const claimed = await prisma.outboxDelivery.updateMany({
    where: {
      ...due,
      eventId,
      consumer,
      attempt: next.attempt,
      lease: next.lease,
    },
    data: {
      lease,
      due: new Date(now.getTime() + 30000),
      status: "IN_FLIGHT",
      attempt: { increment: 1 },
    },
  });
  if (!claimed.count) return false;
  const target = targets.find((c) => c.name === consumer);
  const payloadJson = event.payloadJson as Record<string, unknown>;
  const valid =
    verifyOutboxAuditChecksum(
      { ...event, payloadJson },
      event.auditChecksum,
      signingKey,
    ) &&
    payloadJson.trace === eventId &&
    payloadJson.teamId === event.teamId;
  const attempt = next.attempt + 1;
  let sent = false;
  if (target && valid && attempt <= event.maxAttempts) {
    const body = JSON.stringify({
      specversion: "1.0",
      id: eventId,
      type: event.eventType,
      time: event.createdAt.toISOString(),
      source: event.source,
      subject: event.subject,
      datacontenttype: "application/json",
      data: payloadJson,
    });
    try {
      const result = await transport(target.url, {
        method: "POST",
        body,
        headers: {
          "content-type": "application/cloudevents+json",
          "Idempotency-Key": eventId + ":" + consumer,
          "X-DocuSend-Signature": computeHmacSha256Hex(body, signingKey),
        },
        signal: AbortSignal.timeout(5000),
        redirect: "error",
      });
      sent = result.ok;
      await result.body?.cancel();
    } catch {
      sent = false;
    }
  }
  const status = sent
    ? "DELIVERED"
    : !valid || attempt >= event.maxAttempts
      ? "DEAD_LETTER"
      : "PENDING";
  await prisma.$transaction(async (tx) => {
    // Serialize the aggregate even when two independent consumers finish together.
    await tx.$queryRaw`SELECT id FROM "docusend_papermaker_cloudevents_outbox_f13" WHERE id=${eventId} FOR UPDATE`;
    const changed = await tx.outboxDelivery.updateMany({
      where: { eventId, consumer, lease },
      data: {
        status,
        lease: null,
        deliveredAt: sent ? now : null,
        due: new Date(
          computeExponentialJitterBackoff({ attempt, nowMs: now.getTime() })
            .nextAttemptAt,
        ),
      },
    });
    if (!changed.count) return;
    const rows = await tx.outboxDelivery.findMany({ where: { eventId } });
    const complete = rows.every((r) => r.status === "DELIVERED");
    await tx.cloudEventsOutbox.update({
      where: { id: eventId },
      data: {
        version: { increment: 1 },
        attemptCount: { increment: 1 },
        deliveredAt: complete ? now : null,
        status: complete
          ? "DELIVERED"
          : rows.some((r) => r.status === "DEAD_LETTER")
            ? "DEAD_LETTER"
            : "PENDING",
      },
    });
  });
  return true;
}
