import { randomUUID } from "node:crypto";
import { z } from "zod";

import { resolveSigningSecret } from "@/lib/api/v2/docusend-env";
import {
  type Input,
  type Mutation,
  OperationError,
  type Workspace,
} from "@/lib/workspace-operations/endpoint";

import { clearance } from "./access";
import { computeVdrChecksum } from "./crypto";
import { PrismaMultiTierVdrRepository } from "./repository";
import { MultiTierVdrService } from "./service";
import {
  VALID_VDR_ROOM_STATUSES,
  VALID_VDR_TIER_LEVELS,
  type VdrRoomRecord,
} from "./types";

export const feature = "multi-tier-vdr";
export const eventType = "com.signet.r35.multi_tier_virtual_data_rooms_vdr.v1";
const id = z
  .string()
  .regex(/^[a-zA-Z0-9._:-]{1,128}$/)
  .refine((v) => !["__proto__", "constructor", "prototype"].includes(v));
const label = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine((s) => Array.from(s).every((c) => c.charCodeAt(0) >= 32));
const tier = z.enum(VALID_VDR_TIER_LEVELS);
const status = z.enum(VALID_VDR_ROOM_STATUSES);
const clock = z.number().int().min(0).max(1_999_999_999);
const version = z.literal(1).optional();
const update = {
  schemaVersion: version,
  roomId: id,
  expectedVersion: clock.min(1),
};
function safe(value: unknown, depth = 0): boolean {
  if (depth > 8) return false;
  if (value === null || typeof value !== "object")
    return typeof value !== "number" || Number.isFinite(value);
  const entries = Object.entries(value);
  return (
    entries.length <= 128 &&
    entries.every(([k, v]) => id.safeParse(k).success && safe(v, depth + 1))
  );
}
const payload = z.custom<Input>(
  (v) =>
    !!v &&
    typeof v === "object" &&
    !Array.isArray(v) &&
    safe(v) &&
    Buffer.byteLength(JSON.stringify(v)) <= 16384,
);
const create = z
  .object({
    schemaVersion: version,
    action: z.literal("create").optional(),
    dataroomId: id,
    name: label.optional(),
    tierLevel: tier,
    payload: payload.optional(),
  })
  .strict();
const append = z
  .object({
    ...update,
    action: z.literal("delta"),
    delta: payload.refine((v) => Object.keys(v).length > 0),
    incomingLamportClock: clock.optional(),
    incomingVectorClock: z.record(id, clock).optional(),
  })
  .strict();
const compact = z.object({ ...update, action: z.literal("compact") }).strict();
const patch = z
  .object({
    ...update,
    name: label.optional(),
    status: status.optional(),
    tierLevel: tier.optional(),
    payload: payload.optional(),
  })
  .strict()
  .refine((v) => v.name || v.status || v.tierLevel || v.payload);
const remove = z.object(update).strict();
const flag = z.enum(["true", "false"]).optional();
const query = z
  .object({
    schemaVersion: z.literal("1").optional(),
    roomId: id.optional(),
    status: status.optional(),
    tierLevel: tier.optional(),
    after: z
      .string()
      .regex(/^\d{1,10}$/)
      .transform(Number)
      .pipe(clock)
      .optional(),
    includeDeltas: flag,
    includeCompacted: flag,
  })
  .strict();

function service(ctx: Workspace) {
  return new MultiTierVdrService({
    repository: new PrismaMultiTierVdrRepository(ctx),
  });
}
function projection(room: VdrRoomRecord) {
  const {
    id,
    dataroomId,
    name,
    tierLevel,
    status,
    version,
    lamportClock,
    auditChecksum,
    payloadJson,
  } = room;
  return {
    id,
    dataroomId,
    name,
    tierLevel,
    status,
    version,
    lamportClock,
    auditChecksum,
    payloadJson,
  };
}

// Tickets allow only an invalidation signal. Readers must fetch actual content
// through a new authenticated request, including on reconnect.
function streamTicket({ teamId, userId, role, authMethod }: Workspace) {
  if (authMethod !== "session" || process.env.VDR_STREAM_ENABLED !== "true")
    return;
  const data = Buffer.from(
    JSON.stringify({
      teamId,
      userId,
      role,
      exp: Date.now() + 60000,
      nonce: randomUUID(),
    }),
  ).toString("base64url");
  return (
    data +
    "." +
    computeVdrChecksum(
      ["vdr-stream-v1", data],
      resolveSigningSecret(["VDR_AUDIT_HMAC_SECRET"]),
    )
  );
}

export async function read(ctx: Workspace, raw: Input) {
  const { tx, teamId, role } = ctx;
  const q = query.parse(raw);
  // Serialize the head, delta window and resource list with writes and compaction.
  await tx.$queryRaw`SELECT "count" FROM "WorkspaceWindow" WHERE "teamId"=${teamId} AND feature=${feature} FOR SHARE`;
  const engine = service(ctx);
  const meta = { schemaVersion: 1, eventType, streamTicket: streamTicket(ctx) };
  if (q.roomId) {
    const room = await engine.getRoom(teamId, q.roomId);
    const folders = await tx.dataroomFolder.findMany({
      where: {
        dataroomId: room.dataroomId,
        dataroom: { teamId, isFrozen: false },
        parentId: null,
      },
      select: { id: true, name: true },
      orderBy: { id: "asc" },
      take: 100,
    });
    const includeCompacted = q.includeCompacted === "true";
    if (includeCompacted && role !== "ADMIN")
      throw new OperationError(403, "HISTORY_DENIED");
    if (q.after !== undefined && q.after > room.lamportClock)
      throw new OperationError(409, "CLOCK_AHEAD");
    const deltas =
      q.includeDeltas === "true" || q.after !== undefined
        ? (
            await engine.listDeltas(teamId, room.id, { includeCompacted })
          ).filter((d) => d.lamportClock > (q.after ?? 0))
        : undefined;
    return { ...meta, room: projection(room), folders, deltas };
  }
  if (q.after !== undefined || q.includeDeltas || q.includeCompacted)
    throw new OperationError(400, "ROOM_REQUIRED");
  const rooms = await engine.listRooms({
    teamId,
    status: q.status,
    tierLevel: q.tierLevel,
  });
  const available =
    role === "MEMBER"
      ? []
      : await tx.dataroom.findMany({
          where: { teamId, isFrozen: false, tierPolicy: null },
          select: { id: true, name: true },
          take: 100,
          orderBy: [{ name: "asc" }, { id: "asc" }],
        });
  return {
    ...meta,
    rooms: rooms.map(projection),
    count: rooms.length,
    available,
    tiers: clearance(role),
  };
}

async function lockParent({ tx, teamId }: Workspace, dataroomId: string) {
  const [row] = await tx.$queryRaw<
    { name: string }[]
  >`SELECT name FROM "Dataroom" WHERE id=${dataroomId} AND "teamId"=${teamId} AND NOT "isFrozen" FOR SHARE`;
  if (!row) throw new OperationError(404, "ROOM_NOT_FOUND");
  return row;
}

export async function write(ctx: Mutation, raw: Input) {
  const { teamId, userId, role, method, key } = ctx;
  const engine = service(ctx);
  if (
    method === "POST" &&
    (raw.action === undefined || raw.action === "create")
  ) {
    const data = create.parse(raw);
    if (!clearance(role).includes(data.tierLevel))
      throw new OperationError(403, "TIER_DENIED");
    const parent = await lockParent(ctx, data.dataroomId);
    const { room } = await engine.createRoom({
      ...data,
      teamId,
      idempotencyKey: key,
      name: data.name ?? parent.name,
      createdByUserId: userId,
    });
    return { target: room.id, revision: room.version };
  }

  const { roomId, expectedVersion } = remove.passthrough().parse(raw);
  const previous = await engine.getRoom(teamId, roomId);
  await lockParent(ctx, previous.dataroomId);
  if (previous.version !== expectedVersion)
    throw new OperationError(409, "VERSION_CONFLICT");
  const base = { roomId, teamId, expectedVersion, actorNodeId: userId };
  if (method === "DELETE") {
    remove.parse(raw);
    await engine.deleteRoom({ teamId, roomId });
    return { target: roomId, revision: expectedVersion + 1 };
  }
  if (method === "PATCH") {
    const changes = patch.parse(raw);
    if (changes.tierLevel && !clearance(role).includes(changes.tierLevel))
      throw new OperationError(403, "TIER_DENIED");
    if (
      role !== "ADMIN" &&
      (changes.status === "ARCHIVED" ||
        (changes.tierLevel && changes.tierLevel < previous.tierLevel))
    )
      throw new OperationError(403, "ADMIN_REQUIRED");
    if (
      previous.status !== "ACTIVE" &&
      !(
        changes.status === "ACTIVE" &&
        !changes.payload &&
        !changes.name &&
        !changes.tierLevel
      )
    )
      throw new OperationError(409, "ROOM_LOCKED");
    await engine.updateRoom({ ...base, ...changes, actorUserId: userId });
  } else if (raw.action === "compact") {
    compact.parse(raw);
    await engine.compactDeltas(base);
  } else {
    if (previous.status !== "ACTIVE")
      throw new OperationError(409, "ROOM_LOCKED");
    const data = append.parse(raw);
    if ((data.incomingLamportClock ?? 0) > previous.lamportClock + 1024)
      throw new OperationError(400, "CLOCK_AHEAD");
    // Remote clocks are observations, never authority to impersonate another node.
    if (data.incomingVectorClock) {
      const last = (await engine.listDeltas(teamId, roomId)).at(-1);
      for (const [node, value] of Object.entries(data.incomingVectorClock))
        if (value > (last?.vectorClockJson[node] ?? 0))
          throw new OperationError(409, "CLOCK_AHEAD");
    }
    await engine.appendDelta({ ...data, ...base });
  }
  return { target: roomId, revision: expectedVersion + 1 };
}
