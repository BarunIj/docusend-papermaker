import { randomUUID } from "node:crypto";
import { z } from "zod";

import { visibleRooms } from "@/lib/multi-tier-vdr/access";
import prisma from "@/lib/prisma";
import {
  extractEmailDomain,
  isEmailMatched,
  isGenericDomain,
} from "@/lib/utils/email-domain";
import {
  type Input,
  type Mutation,
  OperationError,
  type Workspace,
} from "@/lib/workspace-operations/endpoint";
import { sealed, verified } from "@/lib/workspace-operations/proof";

const domain = "ghost-buyer-alert";

const room = z.object({ roomId: z.string().min(1).max(128) }).strict();
const schedule = room.extend({ version: z.number().int().positive() });
// Leave headroom for the one-minute scheduler inside the 15-minute alert budget.
const cadenceMs = 10 * 60_000;
type Recipient = {
  tx: Workspace["tx"];
  teamId: string;
  ownerId: string;
  dataroomId: string;
};
async function permitted({ tx, teamId, ownerId, dataroomId }: Recipient) {
  const user = await tx.userTeam.findFirst({
    where: {
      teamId,
      userId: ownerId,
      role: "ADMIN",
      status: "ACTIVE",
      blockedAt: null,
    },
  });
  return (
    !!user &&
    !!(await tx.dataroom.findFirst({
      where: {
        id: dataroomId,
        teamId,
        isFrozen: false,
        ...visibleRooms("ADMIN", true),
      },
    }))
  );
}
async function summary({ tx, teamId, dataroomId }: Recipient, until: Date) {
  const visits = await tx.view.findMany({
    where: {
      teamId,
      dataroomId,
      verified: true,
      isArchived: false,
      viewType: "DATAROOM_VIEW",
      viewedAt: { gt: new Date(+until - 86400000), lte: until },
      viewer: { verified: true, teamId },
      link: {
        teamId,
        dataroomId,
        audienceType: "GENERAL",
        groupId: null,
        permissionGroupId: null,
        isArchived: false,
        deletedAt: null,
        linkType: "DATAROOM_LINK",
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
    },
    select: {
      id: true,
      viewerId: true,
      viewedAt: true,
      downloadedAt: true,
      linkId: true,
      viewer: { select: { email: true, notificationPreferences: true } },
      link: {
        select: {
          allowList: true,
          denyList: true,
          allowDownload: true,
          viewerInvitations: {
            where: { status: "SENT", viewer: { teamId } },
            select: { viewerId: true, sentAt: true },
          },
        },
      },
    },
    orderBy: { id: "asc" },
    take: 2001,
  });
  if (visits.length > 2000) throw new OperationError(409, "WINDOW_LIMIT");
  const users = await tx.userTeam.findMany({
    where: { teamId },
    select: { user: { select: { email: true } } },
  });
  const staff = new Set(users.map((u) => u.user.email?.trim().toLowerCase()));
  const visitors = new Set<string>(),
    invited = new Set<string>();
  const downloads = new Map<string, Set<string>>();
  const evidence: string[] = [];
  for (const v of visits) {
    const email = v.viewer!.email.trim().toLowerCase(),
      link = v.link;
    const d = extractEmailDomain(email);
    const pref = v.viewer?.notificationPreferences as {
      dataroom?: Record<string, { enabled?: boolean }>;
    } | null;
    if (
      !d ||
      staff.has(email) ||
      pref?.dataroom?.[dataroomId]?.enabled === false ||
      link.denyList.some((p) => isEmailMatched(email, p)) ||
      (link.allowList.length &&
        !link.allowList.some((p) => isEmailMatched(email, p)))
    )
      continue;
    visitors.add(email);
    evidence.push(v.id);
    if (
      link.viewerInvitations.some(
        (i) => i.viewerId === v.viewerId && i.sentAt <= v.viewedAt,
      )
    ) {
      invited.add(v.linkId);
      continue;
    }
    if (
      !isGenericDomain(d) &&
      link.allowDownload &&
      v.downloadedAt &&
      v.downloadedAt >= v.viewedAt &&
      v.downloadedAt <= until
    ) {
      const domains = downloads.get(v.linkId) ?? new Set<string>();
      domains.add(d);
      downloads.set(v.linkId, domains);
    }
  }
  if (visitors.size < 3) return null;
  const review = [...downloads].some(
    ([link, domains]) => invited.has(link) && domains.size >= 2,
  );
  return {
    asOf: until.toISOString(),
    visitors: visitors.size,
    visits: evidence.length,
    review,
    evidence: sealed("visit-window", { teamId, dataroomId, evidence })
      .auditChecksum,
  };
}
async function deliver(r: Recipient, now: Date) {
  const { tx, teamId, dataroomId, ownerId } = r;
  const value = await summary(r, now);
  if (!value) return;
  const idempotencyKey = [
    ownerId,
    dataroomId,
    Math.floor(+now / cadenceMs),
  ].join(":");
  const where = { teamId_idempotencyKey: { teamId, idempotencyKey } };
  const previous = await tx.ghostBuyerAlert.findUnique({ where });
  if (previous) verified(domain, previous);
  const data = sealed(domain, {
    id: previous?.id ?? randomUUID(),
    teamId,
    dataroomId,
    createdByUserId: ownerId,
    idempotencyKey,
    asnConfidence: 0,
    alertLatencyMin: 0,
    status: value.review ? "REVIEW" : "SUMMARY",
    payloadJson: value,
    version: (previous?.version ?? 0) + 1,
  });
  await tx.ghostBuyerAlert.upsert({
    where,
    create: data,
    update: data,
  });
}
export async function runDueDigests(now = new Date()) {
  // Lock one recipient per transaction. A stopped or revoked schedule cannot
  // be delivered by a second worker holding an older queue snapshot.
  const batch = await prisma.ghostDigestSchedule.findMany({
    where: { active: true, nextRun: { lte: now } },
    take: 50,
    orderBy: { nextRun: "asc" },
  });
  let done = 0;
  let failed = 0;
  for (const { teamId, ownerId, dataroomId } of batch) {
    const key = { teamId, ownerId, dataroomId };
    try {
      const claimed = await prisma.$transaction(async (tx) => {
        const claim = await tx.ghostDigestSchedule.updateMany({
          where: { ...key, active: true, nextRun: { lte: now } },
          data: { nextRun: new Date(+now + cadenceMs) },
        });
        if (!claim.count) return false;
        const r = { ...key, tx };
        if (await permitted(r)) await deliver(r, now);
        else {
          await tx.ghostDigestSchedule.updateMany({
            where: key,
            data: { active: false, version: { increment: 1 } },
          });
          await tx.ghostBuyerAlert.deleteMany({
            where: {
              teamId,
              dataroomId,
              createdByUserId: ownerId,
              status: { in: ["SUMMARY", "REVIEW"] },
            },
          });
        }
        return true;
      });
      if (claimed) done++;
    } catch {
      // The failed claim rolled back. Keep processing other teams and report
      // a failed worker invocation without logging recipient identifiers.
      failed++;
    }
  }
  if (failed) throw new Error("Failed digest schedules: " + failed);
  return done;
}
export async function read(
  { tx, teamId, userId: ownerId, role }: Workspace,
  raw: Input,
) {
  z.object({}).strict().parse(raw);
  const rooms = await tx.dataroom.findMany({
    where: { teamId, isFrozen: false, ...visibleRooms(role, true) },
    orderBy: { id: "asc" },
    select: { id: true, name: true },
    take: 100,
  });
  const subscriptions = await tx.ghostDigestSchedule.findMany({
    where: {
      teamId,
      ownerId,
      dataroomId: { in: rooms.map((r) => r.id) },
      active: true,
    },
  });
  const schedules = [];
  for (const s of subscriptions) {
    const { dataroomId, nextRun, version } = s;
    const row = await tx.ghostBuyerAlert.findFirst({
      where: {
        teamId,
        dataroomId,
        createdByUserId: ownerId,
        status: { in: ["SUMMARY", "REVIEW"] },
      },
      orderBy: { createdAt: "desc" },
    });
    let digest = null;
    if (row) {
      const value = verified(domain, row).payloadJson as { asOf: string };
      const asOf = new Date(value.asOf);
      if (+asOf > Date.now() - 86400000) {
        const latest = await summary({ teamId, dataroomId, ownerId, tx }, asOf);
        if (
          latest &&
          sealed("summary", latest).auditChecksum ===
            sealed("summary", value).auditChecksum
        )
          digest = {
            visitors: latest.visitors,
            visits: latest.visits,
            review: latest.review,
            asOf: latest.asOf,
          };
      }
    }
    schedules.push({ roomId: dataroomId, nextRun, version, digest });
  }
  return { rooms, schedules };
}
export async function write(
  { tx, teamId, userId: ownerId, method }: Mutation,
  raw: Input,
) {
  const cmd = method === "POST" ? room.parse(raw) : schedule.parse(raw);
  const key = { teamId, dataroomId: cmd.roomId, ownerId };
  const r = { ...key, tx };
  if (!(await permitted(r))) throw new OperationError(404, "ROOM_UNAVAILABLE");
  const where = { teamId_dataroomId_ownerId: key };
  const old = await tx.ghostDigestSchedule.findUnique({ where });
  const active = method !== "DELETE";
  if (
    method === "POST"
      ? old?.active
      : !old?.active || !("version" in cmd) || cmd.version !== old.version
  )
    throw new OperationError(409, "SCHEDULE_CHANGED");
  const now = new Date();
  const data = {
    active,
    version: (old?.version ?? 0) + 1,
    nextRun: new Date(+now + cadenceMs),
  };
  await tx.ghostDigestSchedule.upsert({
    where,
    create: { ...key, ...data },
    update: data,
  });
  if (active) await deliver(r, now);
  else
    await tx.ghostBuyerAlert.deleteMany({
      where: {
        teamId,
        dataroomId: cmd.roomId,
        createdByUserId: ownerId,
        status: { in: ["SUMMARY", "REVIEW"] },
      },
    });
  return { target: cmd.roomId, revision: data.version };
}
