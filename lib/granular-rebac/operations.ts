import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";

import { visibleRooms } from "@/lib/multi-tier-vdr/access";
import {
  type Input,
  type Mutation,
  OperationError,
  type Workspace,
} from "@/lib/workspace-operations/endpoint";
import { sealed, verified } from "@/lib/workspace-operations/proof";

const domain = "granular-rebac";
const ref = z
  .object({ id: z.string().uuid(), version: z.number().int().positive() })
  .strict();

const id = z.string().min(1).max(128);
const select = z.object({ groupId: id }).strict();
const grant = select.extend({
  token: z.string().length(64),
  resourceId: id,
  relation: z.enum(["DENY", "VIEW", "DOWNLOAD"]),
});
type Resource = {
  id: string;
  parent: string | null;
  name: string;
  kind: "FILE" | "FOLDER";
};
function ancestors(nodes: Map<string, Resource>, item: Resource) {
  const path: Resource[] = [];
  let current: Resource | undefined = item;
  while (current) {
    if (path.includes(current) || path.length > 64)
      throw new OperationError(409, "INVALID_HIERARCHY");
    path.push(current);
    if (!current.parent) break;
    current = nodes.get(current.parent);
    if (!current || current.kind !== "FOLDER")
      throw new OperationError(409, "INVALID_HIERARCHY");
  }
  return path;
}
async function groups({ tx, teamId, role }: Workspace, groupId?: string) {
  return tx.viewerGroup.findMany({
    where: {
      id: groupId,
      teamId,
      allowAll: false,
      dataroom: { teamId, isFrozen: false, ...visibleRooms(role, true) },
    },
    select: { id: true, name: true, dataroomId: true },
    orderBy: { id: "asc" },
    take: 100,
  });
}
async function snapshot(ctx: Workspace, groupId: string, lock = false) {
  const { tx, teamId } = ctx;
  if (lock)
    await tx.$queryRaw`SELECT id FROM "ViewerGroup" WHERE id=${groupId} AND "teamId"=${teamId} FOR UPDATE`;
  const [g] = await groups(ctx, groupId);
  if (!g) throw new OperationError(404, "GROUP_MISSING");
  const dataroomId = g.dataroomId;
  if (lock) {
    await tx.$queryRaw`SELECT id FROM "DataroomFolder" WHERE "dataroomId"=${dataroomId} ORDER BY id FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM "DataroomDocument" WHERE "dataroomId"=${dataroomId} ORDER BY id FOR SHARE`;
  }
  const folders = await tx.dataroomFolder.findMany({
    where: { dataroomId },
    select: { id: true, name: true, parentId: true },
    orderBy: { id: "asc" },
    take: 501,
  });
  const files = await tx.dataroomDocument.findMany({
    where: { dataroomId, document: { teamId } },
    select: {
      id: true,
      folderId: true,
      document: { select: { name: true, id: true } },
    },
    orderBy: { id: "asc" },
    take: 501,
  });
  const items: Resource[] = [
    ...folders.map((f) => ({
      id: f.id,
      parent: f.parentId,
      name: f.name,
      kind: "FOLDER" as const,
    })),
    ...files.map((f) => ({
      id: f.id,
      parent: f.folderId,
      name: f.document.name,
      kind: "FILE" as const,
    })),
  ];
  const nodes = new Map(items.map((i) => [i.id, i]));
  if (items.length > 500 || nodes.size !== items.length)
    throw new OperationError(409, "ROOM_LIMIT");
  const controls = await tx.viewerGroupAccessControls.findMany({
    where: { groupId },
    orderBy: { id: "asc" },
  });
  const external = controls.some((c) => !c.id.startsWith("rebac-"));
  const policies = (
    await tx.granularRebacPolicy.findMany({
      where: {
        teamId,
        principalId: groupId,
        roomId: dataroomId,
        status: "ACTIVE",
      },
      orderBy: { id: "asc" },
    })
  ).map((r) => verified(domain, r));
  const source = sealed("layout", {
    teamId,
    groupId,
    dataroomId,
    folders,
    files,
  }).auditChecksum;
  const token = sealed("authority", {
    source,
    policies,
    controls,
  }).auditChecksum;
  const stale = policies.some(
    (p) => (p.payloadJson as { source: string }).source !== source,
  );
  return {
    g,
    items,
    nodes,
    controls,
    external,
    policies,
    source,
    token,
    stale,
  };
}
type State = Awaited<ReturnType<typeof snapshot>>;
function evaluate(state: State) {
  const rules = new Map(state.policies.map((p) => [p.resourceId, p]));
  return state.items.map((i) => {
    const chain = ancestors(state.nodes, i).flatMap(
      (n) => rules.get(n.id) ?? [],
    );
    const p = rules.get(i.id);
    const relation =
      state.stale || chain.some((c) => c.relation === "DENY")
        ? "DENY"
        : (chain[0]?.relation ?? "DENY");
    return {
      ...i,
      effective: relation,
      policy: p ? { id: p.id, version: p.version, relation: p.relation } : null,
    };
  });
}
function viewerControls(items: ReturnType<typeof evaluate>) {
  return items
    .filter((i) => i.effective !== "DENY")
    .map((i) => ({
      itemId: i.id,
      itemType:
        i.kind === "FILE"
          ? ("DATAROOM_DOCUMENT" as const)
          : ("DATAROOM_FOLDER" as const),
      canView: true,
      canDownload: i.effective === "DOWNLOAD",
    }));
}

async function currentAuthority(ctx: Workspace, groupId: string, lock = false) {
  const state = await snapshot(ctx, groupId, lock);
  if (state.external || state.stale || !state.policies.length) return state;
  // Moving an item back can restore the exact old layout hash. The database
  // has already withdrawn its grants, so matching the layout alone is unsafe.
  const stored = new Map(
    state.controls.map((control) => [control.itemId, control]),
  );
  const expected = viewerControls(evaluate(state));
  const stale =
    expected.length !== stored.size ||
    expected.some((grant) => {
      const row = stored.get(grant.itemId);
      return (
        !row ||
        row.itemType !== grant.itemType ||
        row.canView !== grant.canView ||
        row.canDownload !== grant.canDownload
      );
    });
  return { ...state, stale };
}

function deliveryStatus(row: {
  receipt: string | null;
  deadAt: Date | null;
  lease: string | null;
  attempts: number;
}) {
  if (row.receipt) return "delivered";
  if (row.deadAt) return "dead";
  if (row.lease) return "sending";
  return row.attempts ? "retry" : "queued";
}

export async function read(ctx: Workspace, raw: Input) {
  if ("delivery" in raw) {
    const { delivery } = z
      .object({ delivery: z.string().uuid() })
      .strict()
      .parse(raw);
    const row = await ctx.tx.granularRebacDelivery.findFirst({
      where: { teamId: ctx.teamId, id: delivery },
    });
    if (!row) throw new OperationError(404, "NOT_FOUND");
    return {
      delivery,
      revision: row.revision,
      status: deliveryStatus(row),
      attempts: row.attempts,
    };
  }
  const { groupId } = select.partial().parse(raw);
  const choices = await groups(ctx);
  const target = groupId ?? choices[0]?.id;
  if (!target) return { groups: choices, items: [] };
  const s = await currentAuthority(ctx, target);
  const latest = await ctx.tx.granularRebacDelivery.findFirst({
    where: { teamId: ctx.teamId, policy: { principalId: target } },
    orderBy: { seq: "desc" },
    select: {
      id: true,
      receipt: true,
      deadAt: true,
      lease: true,
      attempts: true,
    },
  });
  return {
    delivery: latest?.id,
    deliveryStatus: latest ? deliveryStatus(latest) : undefined,
    groups: choices,
    groupId: target,
    token: s.token,
    stale: s.stale,
    external: s.external,
    items: evaluate(s),
    rules: s.policies.map((p) => ({
      id: p.id,
      version: p.version,
      resourceId: p.resourceId,
      relation: p.relation,
    })),
  };
}
export async function write(ctx: Mutation, raw: Input) {
  const { teamId, tx, method } = ctx;
  const remove = method === "DELETE";
  const cmd =
    method === "POST"
      ? grant.parse(raw)
      : remove
        ? select
            .extend({ token: z.string().length(64), ...ref.shape })
            .parse(raw)
        : grant.extend(ref.shape).parse(raw);
  const s = await currentAuthority(ctx, cmd.groupId, true);
  if (s.external || cmd.token !== s.token)
    throw new OperationError(409, "AUTHORITY_CHANGED");
  const old =
    "id" in cmd
      ? s.policies.find((p) => p.id === cmd.id && p.version === cmd.version)
      : undefined;
  if (method !== "POST" && !old)
    throw new OperationError(409, "REVISION_CHANGED");
  const resourceId = "resourceId" in cmd ? cmd.resourceId : old!.resourceId;
  const item = s.nodes.get(resourceId);
  if (!remove && (!item || s.stale || (old && old.resourceId !== resourceId)))
    throw new OperationError(409, "LAYOUT_CHANGED");
  if (!old && s.policies.some((p) => p.resourceId === resourceId))
    throw new OperationError(409, "USE_EXISTING_RULE");
  const relation = "relation" in cmd ? cmd.relation : "DENY";
  const data = sealed(domain, {
    id: old?.id ?? randomUUID(),
    teamId,
    roomId: s.g.dataroomId,
    resourceType: item?.kind ?? old!.resourceType,
    resourceId,
    principalId: s.g.id,
    relation,
    permissionMask: relation === "DOWNLOAD" ? 3 : relation === "VIEW" ? 1 : 0,
    status: remove ? "REVOKED" : "ACTIVE",
    idempotencyKey: old?.idempotencyKey ?? ctx.key,
    createdByUserId: ctx.userId,
    version: (old?.version ?? 0) + 1,
    payloadJson: { source: s.source },
  });
  if (old)
    await tx.granularRebacPolicy.update({
      where: { id: old.id, teamId, version: old.version },
      data,
    });
  else await tx.granularRebacPolicy.create({ data });
  const next = await snapshot(ctx, s.g.id);
  const results = evaluate(next);
  if (
    !remove &&
    relation !== "DENY" &&
    results.some((i) => i.id === resourceId && i.effective === "DENY")
  )
    throw new OperationError(409, "ANCESTOR_DENIED");
  await tx.viewerGroupAccessControls.deleteMany({
    where: { groupId: s.g.id, id: { startsWith: "rebac-" } },
  });
  // Deleting a stale rule must not silently reactivate the remaining ones.
  const allowed = s.stale ? [] : viewerControls(results);
  if (allowed.length)
    await tx.viewerGroupAccessControls.createMany({
      data: allowed.map((grant) => ({
        id: "rebac-" + randomUUID(),
        groupId: s.g.id,
        ...grant,
      })),
    });
  // A failed enqueue aborts the policy update and its viewer controls.
  await tx.granularRebacDelivery.create({
    data: sealed("rebac-notice", {
      id: randomUUID(),
      teamId,
      policyKey: data.idempotencyKey,
      target: data.id,
      revision: data.version,
      actorId: ctx.userId,
      trace: createHash("sha256").update(ctx.key).digest("hex"),
    }),
  });
  return { target: data.id, revision: data.version };
}
