import { randomUUID } from "node:crypto";
import { z } from "zod";

import { visibleRooms } from "@/lib/multi-tier-vdr/access";
import prisma from "@/lib/prisma";
import {
  extractEmailDomain,
  isEmailMatched,
  isGenericEmail,
} from "@/lib/utils/email-domain";
import {
  type Input,
  type Mutation,
  OperationError,
  type Workspace,
} from "@/lib/workspace-operations/endpoint";
import { sealed, verified } from "@/lib/workspace-operations/proof";

import { networkEnabled } from "./network";

const domain = "ghost-buyer-alert";

const room = z.object({ roomId: z.string().min(1).max(128) }).strict();
const subscribe = room.extend({ email: z.boolean().optional() });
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
  // Single-file and bulk downloads are recorded on child document visits.
  // Bind them to this exact viewer, link and room. Aggregate in PostgreSQL so
  // a large bulk download can only contribute one timestamp per room visit.
  const children = await tx.$queryRaw<{ id: string; at: Date }[]>`
    SELECT parent.id, MIN(child."downloadedAt") AS "at"
    FROM "View" parent
    JOIN "View" child ON child."dataroomViewId" = parent.id
      AND child."teamId" = parent."teamId"
      AND child."dataroomId" = parent."dataroomId"
      AND child."linkId" = parent."linkId"
      AND child."viewerId" = parent."viewerId"
    JOIN "Document" doc ON doc.id = child."documentId" AND doc."teamId" = parent."teamId"
    JOIN "DataroomDocument" attachment ON attachment."documentId" = doc.id
      AND attachment."dataroomId" = parent."dataroomId"
    WHERE parent.id = ANY(${visits.map((v) => v.id)}::text[])
      AND parent."teamId" = ${teamId} AND parent."dataroomId" = ${dataroomId}
      AND parent."viewType" = 'DATAROOM_VIEW' AND parent.verified AND NOT parent."isArchived"
      AND child."viewType" = 'DOCUMENT_VIEW' AND child.verified AND NOT child."isArchived"
      AND child."downloadedAt" BETWEEN parent."viewedAt" AND ${until}
    GROUP BY parent.id`;
  const firstDownload = new Map(children.map((child) => [child.id, child.at]));
  const users = await tx.userTeam.findMany({
    where: { teamId },
    select: { user: { select: { email: true } } },
  });
  const staff = new Set(users.map((u) => u.user.email?.trim().toLowerCase()));
  const visitors = new Set<string>(),
    invited = new Set<string>();
  const requireNetwork = networkEnabled(teamId);
  const signals = requireNetwork
    ? await tx.ghostNetworkEvidence.findMany({
        where: {
          teamId,
          dataroomId,
          viewId: { in: visits.map((v) => v.id) },
          expiresAt: { gt: new Date(Math.max(Date.now(), +until)) },
        },
      })
    : [];
  const byView = new Map(
    signals.map((row) => [row.viewId, verified("ghost-network", row)]),
  );
  type Download = {
    domain: string;
    at: number;
    signal: (typeof signals)[number] | undefined;
  };
  const downloads = new Map<string, Download[]>();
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
    const downloadedAt = firstDownload.get(v.id) ?? v.downloadedAt;
    if (
      !isGenericEmail(email) &&
      link.allowDownload &&
      downloadedAt &&
      downloadedAt >= v.viewedAt &&
      downloadedAt <= until
    ) {
      const signal = byView.get(v.id);
      if (
        requireNetwork &&
        (!signal ||
          signal.linkId !== v.linkId ||
          signal.vpn ||
          signal.confidence < 0.75)
      )
        continue;
      const group = downloads.get(v.linkId) ?? [];
      group.push({ domain: d, at: +downloadedAt, signal });
      downloads.set(v.linkId, group);
    }
  }
  if (visitors.size < 3) return null;
  let trigger = 0,
    confidence = 0;
  const proof: string[] = [];
  for (const [link, group] of downloads) {
    if (!invited.has(link)) continue;
    group.sort((a, b) => a.at - b.at);
    for (let i = 1; i < group.length; i++) {
      const current = group[i];
      const earlier = group
        .slice(0, i)
        .find(
          (other) =>
            other.domain !== current.domain &&
            (!requireNetwork ||
              (other.signal &&
                current.signal &&
                other.signal.addressTag !== current.signal.addressTag &&
                (other.signal.networkTag !== current.signal.networkTag ||
                  other.signal.agentTag !== current.signal.agentTag))),
        );
      if (!earlier) continue;
      if (current.at > trigger) {
        trigger = current.at;
        confidence = Math.min(
          current.signal?.confidence ?? 0,
          earlier.signal?.confidence ?? 0,
        );
      }
      if (earlier.signal && current.signal)
        proof.push(earlier.signal.auditChecksum, current.signal.auditChecksum);
      break;
    }
  }
  const review = trigger > 0;
  return {
    asOf: until.toISOString(),
    visitors: visitors.size,
    visits: evidence.length,
    review,
    confidence,
    triggeredAt: trigger || null,
    evidence: sealed("visit-window", {
      teamId,
      dataroomId,
      evidence,
      proof,
      requireNetwork,
    }).auditChecksum,
  };
}
function mailSettings() {
  const token = process.env.GHOST_ALERT_RESEND_KEY?.trim();
  const from = z.string().email().safeParse(process.env.GHOST_ALERT_FROM);
  return token && from.success ? { token, from: from.data } : null;
}
async function recipient({ tx, teamId, dataroomId, ownerId }: Recipient) {
  const user = await tx.user.findUnique({
    where: { id: ownerId },
    select: { email: true, emailVerified: true },
  });
  const email = user?.email?.trim().toLowerCase();
  if (!user?.emailVerified || !email || !z.string().email().safeParse(email))
    return null;
  const consent = sealed("ghost-mail-consent", {
    teamId,
    dataroomId,
    ownerId,
    email,
  }).auditChecksum;
  return { email, consent };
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
    asnConfidence: value.confidence,
    alertLatencyMin: value.triggeredAt
      ? Math.floor((+now - value.triggeredAt) / 60000)
      : 0,
    status: value.review ? "REVIEW" : "SUMMARY",
    payloadJson: value,
    version: (previous?.version ?? 0) + 1,
  });
  return tx.ghostBuyerAlert.upsert({
    where,
    create: data,
    update: data,
  });
}
// Serialize consent changes with the last permission check and a bounded send.
// Reuse the provider key after an ambiguous acknowledgement or local rollback.
async function sendReview(
  key: Omit<Recipient, "tx">,
  alertId: string,
  version: number,
) {
  const { teamId, dataroomId, ownerId } = key;
  await prisma.$transaction(async (tx) => {
    const locked = await tx.ghostDigestSchedule.updateMany({
      where: { ...key, active: true, version, emailConsent: { not: null } },
      data: { version },
    });
    if (!locked.count) return;
    const r = { ...key, tx };
    if (!(await permitted(r))) return;
    const schedule = await tx.ghostDigestSchedule.findUniqueOrThrow({
      where: { teamId_dataroomId_ownerId: key },
    });
    const address = await recipient(r);
    if (!address || address.consent !== schedule.emailConsent) return;
    const row = await tx.ghostBuyerAlert.findFirst({
      where: {
        id: alertId,
        teamId,
        dataroomId,
        createdByUserId: ownerId,
        status: "REVIEW",
      },
    });
    if (!row) return;
    const saved = verified(domain, row).payloadJson as { asOf: string };
    const fresh = await summary(r, new Date(saved.asOf));
    if (
      !fresh?.review ||
      sealed("summary", fresh).auditChecksum !==
        sealed("summary", saved).auditChecksum
    )
      return;
    const id = sealed("ghost-mail-receipt-id", {
      consent: address.consent,
      evidence: fresh.evidence,
    }).auditChecksum;
    const receipt = await tx.ghostAlertMailReceipt.findUnique({
      where: { id },
    });
    if (receipt) {
      verified("ghost-mail-receipt", receipt);
      return;
    }
    const config = mailSettings();
    if (!config) throw new Error("Mail unavailable");
    const result = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: "Bearer " + config.token,
        "content-type": "application/json",
        "Idempotency-Key": id,
      },
      redirect: "error",
      signal: AbortSignal.timeout(1500),
      body: JSON.stringify({
        from: config.from,
        to: [address.email],
        subject: "Review possible link forwarding",
        text: "Sign in to DocuSend and open Buyer activity alerts to review the signal. To stop these emails, select Stop digest for the room.",
      }),
    });
    if (!result.ok) throw new Error("Mail unavailable");
    const sent = z
      .object({ id: z.string().min(1).max(200) })
      .parse(await result.json());
    await tx.ghostAlertMailReceipt.create({
      data: sealed("ghost-mail-receipt", {
        id,
        teamId,
        alertId,
        sentAt: new Date(),
        providerId: sent.id,
      }),
    });
  });
}
export async function runDueDigests(now = new Date()) {
  await prisma.ghostNetworkEvidence.deleteMany({
    where: { expiresAt: { lte: now } },
  });
  // Lock one recipient per transaction. A stopped or revoked schedule cannot
  // be delivered by a second worker holding an older queue snapshot.
  const batch = await prisma.ghostDigestSchedule.findMany({
    where: { active: true, nextRun: { lte: now } },
    take: 50,
    orderBy: { nextRun: "asc" },
  });
  let done = 0;
  let failed = 0;
  for (const { teamId, ownerId, dataroomId, version } of batch) {
    const key = { teamId, ownerId, dataroomId };
    try {
      const claimed = await prisma.$transaction(async (tx) => {
        const claim = await tx.ghostDigestSchedule.updateMany({
          where: { ...key, active: true, version, nextRun: { lte: now } },
          data: { nextRun: new Date(+now + cadenceMs) },
        });
        if (!claim.count) return false;
        const r = { ...key, tx };
        if (await permitted(r)) {
          const alert = await deliver(r, now);
          if (alert?.status === "REVIEW") {
            const schedule = await tx.ghostDigestSchedule.findUniqueOrThrow({
              where: { teamId_dataroomId_ownerId: key },
            });
            if (schedule.emailConsent) return alert.id;
          }
        } else {
          await tx.ghostDigestSchedule.updateMany({
            where: key,
            data: {
              active: false,
              emailConsent: null,
              version: { increment: 1 },
            },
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
      if (typeof claimed === "string") {
        try {
          await sendReview(key, claimed, version);
        } catch {
          await prisma.ghostDigestSchedule.updateMany({
            where: {
              ...key,
              active: true,
              version,
              nextRun: new Date(+now + cadenceMs),
            },
            data: { nextRun: new Date(+now + 60000) },
          });
          failed++;
          continue;
        }
      }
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
            networkCorroborated: latest.review && latest.confidence >= 0.75,
            asOf: latest.asOf,
          };
      }
    }
    schedules.push({
      roomId: dataroomId,
      nextRun,
      version,
      digest,
      emailEnabled: !!s.emailConsent,
    });
  }
  return { rooms, schedules, mailAvailable: !!mailSettings() };
}
export async function write(
  { tx, teamId, userId: ownerId, method }: Mutation,
  raw: Input,
) {
  const cmd = method === "POST" ? subscribe.parse(raw) : schedule.parse(raw);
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
  let emailConsent =
    active && method !== "POST" ? (old?.emailConsent ?? null) : null;
  if ("email" in cmd && cmd.email) {
    if (!mailSettings()) throw new OperationError(409, "MAIL_DISABLED");
    const address = await recipient(r);
    if (!address) throw new OperationError(409, "VERIFIED_EMAIL_REQUIRED");
    emailConsent = address.consent;
  }
  const now = new Date();
  const data = {
    active,
    emailConsent,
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
