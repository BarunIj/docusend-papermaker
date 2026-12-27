import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";

import {
  getSavedReadiness,
  indexReadinessRoom,
  loadReadinessRoom,
  presentReadiness,
} from "@/lib/dataroom/readiness/room";
import { visibleRooms } from "@/lib/multi-tier-vdr/access";
import {
  type Input,
  type Mutation,
  OperationError,
  type Workspace,
} from "@/lib/workspace-operations/endpoint";
import { sealed, verified } from "@/lib/workspace-operations/proof";

const domain = "ma-readiness-scorer";
const choice = z.object({ roomId: z.string().min(1).max(128) }).strict();
const ref = z
  .object({ id: z.string().uuid(), version: z.number().int().positive() })
  .strict();
async function snapshot({ tx, teamId }: Workspace, roomId: string) {
  const room = await loadReadinessRoom(tx, teamId, roomId);
  if (!room || room.isFrozen) throw new OperationError(404, "ROOM_MISSING");
  if (room.documents.length > 500 || room.folders.length > 500)
    throw new OperationError(409, "ROOM_TOO_LARGE");
  // Never use an unversioned attachment or a client-supplied list as evidence.
  room.documents = room.documents.filter(
    (d) => d.document.versions.length === 1,
  );
  const { revision, checklist } = getSavedReadiness(room);
  const index = indexReadinessRoom(room);
  const positions = new Map(
    index
      .filter((r) => r.type === "document")
      .map((r) => [r.id, r.hierarchicalIndex]),
  );
  const { results, summary } = presentReadiness(
    room,
    checklist,
    revision,
    false,
    index,
  );
  const digest = createHash("sha256")
    .update(JSON.stringify([revision, checklist, index]))
    .digest("hex");
  return {
    digest,
    revision,
    sector: checklist.sector,
    summary,
    items: results.map(({ item, status, evidence }) => ({
      title: item.title,
      requirement: item.requirement,
      status,
      evidence: evidence.map((e) => ({
        index: positions.get(e.id) || e.id,
        name: e.name,
        version: e.version,
        number: e.versionNumber,
      })),
    })),
  };
}

export async function read(ctx: Workspace, raw: Input) {
  const { tx, teamId, role } = ctx;
  const { roomId } = choice.partial().parse(raw);
  const rooms = await tx.dataroom.findMany({
    where: { teamId, id: roomId, isFrozen: false, ...visibleRooms(role) },
    select: { id: true, name: true },
    orderBy: { id: "asc" },
    take: 100,
  });
  if (roomId && !rooms.length) throw new OperationError(404, "ROOM_MISSING");
  const rows = await tx.maReadinessScore.findMany({
    where: {
      teamId,
      roomId: { in: rooms.map((r) => r.id) },
      status: { not: "ARCHIVED" },
    },
    take: 10,
    orderBy: { createdAt: "desc" },
  });
  const live = new Map<string, string>();
  const scores = [];
  for (const row of rows) {
    const { id, roomId, version, coveragePct, status, payloadJson } = verified(
      domain,
      row,
    );
    if (!roomId) continue;
    if (!live.has(roomId))
      live.set(roomId, (await snapshot(ctx, roomId)).digest);
    const data = payloadJson as unknown as Awaited<ReturnType<typeof snapshot>>;
    const stale = live.get(roomId) !== data.digest;
    scores.push({
      id,
      roomId,
      version,
      coveragePct: stale ? null : coveragePct,
      status: stale ? "STALE" : status,
      report: stale ? null : data,
    });
  }
  return { rooms, scores };
}

export async function write(ctx: Mutation, raw: Input) {
  const { tx, teamId, userId, role, method, key } = ctx;
  const lock = async (id: string) => {
    await tx.$queryRaw`SELECT id FROM "Dataroom" WHERE "teamId"=${teamId} AND id=${id} FOR UPDATE`;
    const room = await tx.dataroom.findFirst({
      where: { teamId, id, isFrozen: false, ...visibleRooms(role, true) },
      select: { id: true },
    });
    if (!room) throw new OperationError(404, "ROOM_MISSING");
  };
  if (method === "POST") {
    const { roomId } = choice.parse(raw);
    await lock(roomId);
    const saved = await snapshot(ctx, roomId);
    if (!saved.summary.total)
      throw new OperationError(409, "NO_REQUIRED_ITEMS");
    const id = randomUUID();
    await tx.maReadinessScore.create({
      data: sealed(domain, {
        id,
        teamId,
        roomId,
        idempotencyKey: key,
        sectorTaxonomy: saved.sector,
        version: 1,
        status: "SCORED",
        coveragePct: saved.summary.coveragePercent ?? 0,
        missingDocsJson: saved.items
          .filter(
            (i) =>
              i.requirement === "required" &&
              ["missing", "review"].includes(i.status),
          )
          .map((i) => i.title),
        createdByUserId: userId,
        payloadJson: saved,
      }),
    });
    return { target: id, revision: 1 };
  }
  const { id, version } = ref.parse(raw);
  const row = await tx.maReadinessScore.findFirst({
    where: { id, teamId, status: { not: "ARCHIVED" } },
  });
  if (!row?.roomId) throw new OperationError(404, "SCORE_MISSING");
  await lock(row.roomId);
  verified(domain, row);
  if (version !== row.version)
    throw new OperationError(409, "VERSION_CONFLICT");
  if (
    method === "PATCH" &&
    (row.payloadJson as { digest: string }).digest !==
      (await snapshot(ctx, row.roomId)).digest
  )
    throw new OperationError(409, "RESCORE_REQUIRED");
  const status = method === "DELETE" ? "ARCHIVED" : "REVIEWED";
  const next = sealed(domain, { ...row, status, version: version + 1 });
  await tx.maReadinessScore.update({
    where: { id, version, teamId },
    data: { version: next.version, status, auditChecksum: next.auditChecksum },
  });
  return { target: id, revision: next.version };
}
