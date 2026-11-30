import { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";

import type { PagesRouterTeamContext } from "@/lib/api/auth/with-session-team";
import prisma from "@/lib/prisma";

import {
  IntelligenceError,
  assertTeamAssignee,
  requireManager,
} from "../../intelligence/security";
import { CHECKLIST_TEMPLATES, createChecklist } from "../checklists/templates";
import { calculateReadiness } from "../readiness/score";
import type {
  AnalysisFinding,
  ChecklistRequirement,
  SourceDocument,
} from "../types";
import type { AuditAction } from "./validation";

export const json = (value: unknown): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value));
const running = ["QUEUED", "RETRY", "PROCESSING"];
const verified = ["VERIFIED", "VERIFIED_BY_REVIEWER"];

async function dispatchAudit(auditId: string, teamId: string) {
  const { enqueueAudit } = await import("../jobs/process-audit");
  try {
    return await enqueueAudit(auditId);
  } catch {
    const result = await prisma.dueDiligenceAudit.updateMany({
      where: { id: auditId, teamId, status: "QUEUED" },
      data: {
        status: "FAILED",
        error:
          "Processing could not be queued. Verify the worker configuration, then retry.",
        completedAt: new Date(),
      },
    });
    return { mode: "trigger", status: result.count ? "FAILED" : "PROCESSING" };
  }
}

export async function requireRoom(teamId: string, dataroomId: string) {
  const room = await prisma.dataroom.findFirst({
    where: { id: dataroomId, teamId },
    select: { id: true, name: true, isFrozen: true },
  });
  if (!room) throw new IntelligenceError(404, "Data room not found.");
  return room;
}

export async function findAudit(
  teamId: string,
  dataroomId: string,
  auditId?: string,
) {
  return prisma.dueDiligenceAudit.findFirst({
    where: { teamId, dataroomId, ...(auditId ? { id: auditId } : {}) },
    orderBy: { createdAt: "desc" },
  });
}

export async function currentRoomDocuments(teamId: string, dataroomId: string) {
  return prisma.document.findMany({
    where: { teamId, datarooms: { some: { dataroomId } } },
    select: {
      id: true,
      name: true,
      updatedAt: true,
      versions: {
        orderBy: [{ isPrimary: "desc" }, { versionNumber: "desc" }],
        select: {
          id: true,
          versionNumber: true,
          createdAt: true,
          isPrimary: true,
        },
        take: 100,
      },
    },
    take: 201,
  });
}

/** Revalidate source access and primary versions on every read, including reports. */
export async function auditView(
  teamId: string,
  dataroomId: string,
  auditId?: string,
) {
  const room = await requireRoom(teamId, dataroomId);
  const [audit, current, members, audits] = await Promise.all([
    findAudit(teamId, dataroomId, auditId),
    currentRoomDocuments(teamId, dataroomId),
    prisma.userTeam.findMany({
      where: {
        teamId,
        status: "ACTIVE",
        blockedAt: null,
        OR: [
          { role: { not: "DATAROOM_MEMBER" } },
          { user: { userDatarooms: { some: { dataroomId, teamId } } } },
        ],
      },
      select: {
        userId: true,
        role: true,
        user: { select: { name: true, email: true } },
      },
    }),
    prisma.dueDiligenceAudit.findMany({
      where: { teamId, dataroomId },
      orderBy: { createdAt: "desc" },
      take: 30,
      select: {
        id: true,
        title: true,
        template: true,
        status: true,
        progress: true,
        createdAt: true,
      },
    }),
  ]);
  const people = members.map((m) => ({
    id: m.userId,
    name: m.user.name,
    email: m.user.email,
    role: m.role,
  }));
  if (!audit) {
    if (auditId) throw new IntelligenceError(404, "Audit not found.");
    return {
      room,
      audit: null,
      audits,
      documents: [],
      checklist: [],
      findings: [],
      comparisons: [],
      reviews: [],
      members: people,
      settings: {},
      templates: CHECKLIST_TEMPLATES,
    };
  }
  const [sources, items, findings, comparisons, reviews] = await Promise.all([
    prisma.auditDocument.findMany({
      where: { auditId: audit.id, teamId },
      select: {
        id: true,
        documentId: true,
        versionId: true,
        documentName: true,
        status: true,
        classification: true,
        facts: true,
        error: true,
        createdAt: true,
        updatedAt: true,
      },
      orderBy: { createdAt: "asc" },
    }),
    prisma.auditChecklistItem.findMany({
      where: { auditId: audit.id, teamId },
      orderBy: { createdAt: "asc" },
    }),
    prisma.auditFinding.findMany({
      where: { auditId: audit.id, teamId },
      orderBy: { createdAt: "desc" },
      take: 2000,
    }),
    prisma.auditComparison.findMany({
      where: { auditId: audit.id, teamId },
      orderBy: { createdAt: "desc" },
      take: 100,
    }),
    prisma.intelligenceReviewDecision.findMany({
      where: { auditId: audit.id, teamId },
      orderBy: { createdAt: "desc" },
      take: 500,
    }),
  ]);
  const allowed = new Map(current.map((d) => [d.id, d]));
  const validVersions = new Set(
    current.flatMap((d) => d.versions.map((v) => v.id)),
  );
  const canReadSource = (documentId: string, versionId: string) =>
    Boolean(allowed.get(documentId)?.versions.some((v) => v.id === versionId));
  const primaryVersions = new Set(
    current.flatMap((d) =>
      d.versions.filter((v) => v.isPrimary).map((v) => v.id),
    ),
  );
  const visibleFindings = findings.map((f) => {
    const evidence = Array.isArray(f.evidence)
      ? f.evidence.filter(
          (ref) =>
            ref &&
            typeof ref === "object" &&
            "documentId" in ref &&
            "versionId" in ref &&
            canReadSource(String(ref.documentId), String(ref.versionId)),
        )
      : [];
    const inaccessible =
      f.sourceVersionIds.some((v) => !validVersions.has(v)) ||
      (Array.isArray(f.evidence) && evidence.length !== f.evidence.length);
    return {
      ...f,
      stale:
        f.stale ||
        inaccessible ||
        f.sourceVersionIds.some((v) => !primaryVersions.has(v)),
      ...(inaccessible
        ? {
            title: "Source evidence is no longer available",
            description:
              "This historical finding requires a new review. One or more source documents are no longer accessible in this data room.",
            resolution: null,
            recommendation:
              "Run a new audit using currently authorized documents.",
          }
        : {}),
      evidence: inaccessible ? [] : evidence,
    };
  });
  const checklist = items.map((i) => {
    const ids = i.matchedDocumentIds.filter(
      (d) =>
        allowed.has(d) &&
        sources.some(
          (s) =>
            s.documentId === d &&
            primaryVersions.has(s.versionId) &&
            s.status === "COMPLETED",
        ),
    );
    const versions = ids.flatMap(
      (id) =>
        allowed
          .get(id)
          ?.versions.filter((v) => v.isPrimary)
          .map((v) => v.id) ?? [],
    );
    const lostVerification =
      verified.includes(i.status) &&
      (!i.verifiedVersionIds.length ||
        i.verifiedVersionIds.length !== versions.length ||
        i.verifiedVersionIds.some((v) => !versions.includes(v)));
    const status =
      i.matchedDocumentIds.length &&
      !ids.length &&
      i.status !== "NOT_APPLICABLE"
        ? "MISSING"
        : lostVerification
          ? "NEEDS_HUMAN_REVIEW"
          : i.status;
    return {
      ...i,
      status,
      matchedDocumentIds: ids,
      verifiedVersionIds: lostVerification ? [] : i.verifiedVersionIds,
    };
  });
  const requirements: ChecklistRequirement[] = checklist.map((i) => ({
    ...i,
    category: i.category as ChecklistRequirement["category"],
    status: i.status as ChecklistRequirement["status"],
    documentIds: i.matchedDocumentIds,
    assignedTo: i.assigneeId,
    deadline: i.dueAt?.toISOString(),
    exclusionApproved: i.exclusionApproved,
    reviewReason: i.resolution,
  }));
  const readiness = calculateReadiness({
    items: requirements,
    findings: visibleFindings.map((f) => ({
      ...f,
      status: f.stale ? "STALE" : f.status,
      evidence: f.evidence,
    })) as unknown as AnalysisFinding[],
    documents: current.map((d) => ({
      documentId: d.id,
      versionId: d.versions[0]?.id || "",
      documentName: d.name,
      chunks: [],
    })),
    baselineRequiredIds: Array.isArray(audit.baseline)
      ? (audit.baseline as string[])
      : [],
  });
  return {
    room,
    audit: {
      id: audit.id,
      title: audit.title,
      template: audit.template,
      status: audit.status,
      progress: audit.progress,
      error: audit.error,
      createdAt: audit.createdAt,
      updatedAt: audit.updatedAt,
      readiness,
      readinessScore: readiness.score,
    },
    audits,
    checklist,
    findings: visibleFindings,
    documents: sources
      .filter((s) => canReadSource(s.documentId, s.versionId))
      .map((s) => ({
        ...s,
        name: s.documentName,
        status: primaryVersions.has(s.versionId) ? s.status : "STALE",
        versions: allowed.get(s.documentId)?.versions ?? [],
      })),
    comparisons: comparisons.filter(
      (c) =>
        canReadSource(c.documentId, c.oldVersionId) &&
        canReadSource(c.documentId, c.newVersionId),
    ),
    reviews: sources.some((s) => !canReadSource(s.documentId, s.versionId))
      ? reviews.map((r) => ({
          ...r,
          reason:
            "Review details withheld because source evidence is no longer accessible.",
        }))
      : reviews,
    members: people,
    settings: audit.settings,
    templates: CHECKLIST_TEMPLATES,
    processingMode: process.env.TRIGGER_SECRET_KEY ? "trigger" : "local-worker",
    limits: {
      documentsTruncated: current.length > 200,
      maxDocuments: 200,
      findingsLimit: 2000,
    },
  };
}

export async function mutateAudit(
  ctx: PagesRouterTeamContext,
  dataroomId: string,
  action: AuditAction,
) {
  const { teamId, userId, role } = ctx;
  const room = await requireRoom(teamId, dataroomId);
  if (!ctx.permissions.has("datarooms.write"))
    throw new IntelligenceError(403, "Data room write access is required.");
  if (room.isFrozen && !["cancel", "deleteAudit"].includes(action.action))
    throw new IntelligenceError(409, "This data room is frozen.");
  if (action.action === "start") {
    const docs = await currentRoomDocuments(teamId, dataroomId);
    if (docs.length > 200)
      throw new IntelligenceError(
        400,
        "Select a data room with at most 200 documents for this audit.",
      );
    const requirements = createChecklist(action.template);
    const audit = await prisma.$transaction(
      async (tx) => {
        if (
          await tx.dueDiligenceAudit.findFirst({
            where: { teamId, dataroomId, status: { in: running } },
          })
        )
          throw new IntelligenceError(
            409,
            "An audit is already queued or running.",
          );
        const a = await tx.dueDiligenceAudit.create({
          data: {
            teamId,
            dataroomId,
            title: action.title,
            template: action.template,
            createdById: userId,
          },
        });
        await tx.intelligenceReviewDecision.create({
          data: {
            teamId,
            auditId: a.id,
            actorId: userId,
            action: "START_AUDIT",
            reason: "Audit started using the selected checklist template.",
          },
        });
        for (const d of docs) {
          const v = d.versions.find((version) => version.isPrimary);
          if (v)
            await tx.auditDocument.create({
              data: {
                teamId,
                auditId: a.id,
                documentId: d.id,
                versionId: v.id,
                documentName: d.name,
              },
            });
        }
        const baseline: string[] = [];
        for (const r of requirements) {
          const item = await tx.auditChecklistItem.create({
            data: {
              teamId,
              auditId: a.id,
              title: r.title,
              category: r.category,
              required: r.required,
              weight: r.weight,
            },
          });
          if (item.required) baseline.push(item.id);
        }
        return tx.dueDiligenceAudit.update({
          where: { id: a.id },
          data: { baseline },
        });
      },
      { isolationLevel: "Serializable" },
    );
    const queued = await dispatchAudit(audit.id, teamId);
    return { audit, ...queued };
  }
  const audit = await findAudit(teamId, dataroomId, action.auditId);
  if (!audit) throw new IntelligenceError(404, "Audit not found.");
  const where = { teamId, auditId: audit.id };
  const review = (data: {
    action: string;
    reason: string;
    findingId?: string;
    checklistItemId?: string;
  }) =>
    prisma.intelligenceReviewDecision.create({
      data: { ...where, actorId: userId, ...data },
    });
  if (action.action === "cancel") {
    await prisma.$transaction([
      prisma.dueDiligenceAudit.updateMany({
        where: { id: audit.id, teamId, status: { in: ["QUEUED", "RETRY"] } },
        data: {
          cancelRequested: true,
          status: "CANCELLED",
          completedAt: new Date(),
        },
      }),
      prisma.dueDiligenceAudit.updateMany({
        where: { id: audit.id, teamId, status: "PROCESSING" },
        data: { cancelRequested: true },
      }),
      review({
        action: "CANCEL",
        reason: "Processing cancellation requested by a workspace member.",
      }),
    ]);
  } else if (action.action === "retry") {
    await prisma.$transaction(
      async (tx) => {
        if (
          await tx.dueDiligenceAudit.findFirst({
            where: { teamId, dataroomId, status: { in: running } },
          })
        ) {
          throw new IntelligenceError(
            409,
            "An audit is already queued or running in this data room.",
          );
        }
        await tx.dueDiligenceAudit.update({
          where: { id: audit.id },
          data: {
            status: "QUEUED",
            createdById: userId,
            progress: 0,
            cancelRequested: false,
            leaseToken: null,
            heartbeatAt: null,
            attempts: 0,
            error: null,
            completedAt: null,
          },
        });
        await tx.auditDocument.updateMany({
          where: { ...where, status: { in: ["FAILED", "CANCELLED"] } },
          data: { status: "QUEUED", error: null },
        });
        await tx.intelligenceReviewDecision.create({
          data: {
            ...where,
            actorId: userId,
            action: "RETRY",
            reason: "Retry requested by a workspace member.",
          },
        });
      },
      { isolationLevel: "Serializable" },
    );
    return dispatchAudit(audit.id, teamId);
  } else if (action.action === "updateChecklist") {
    const item = await prisma.auditChecklistItem.findFirst({
      where: { ...where, id: action.itemId },
    });
    if (!item) throw new IntelligenceError(404, "Checklist item not found.");
    await assertTeamAssignee(teamId, action.assigneeId, dataroomId);
    const exclusion =
      action.status === "NOT_APPLICABLE" || action.required === false;
    if (
      exclusion ||
      action.required !== undefined ||
      action.weight !== undefined ||
      action.category !== undefined
    )
      requireManager(role);
    const verifying = verified.includes(action.status ?? "");
    if (
      (exclusion || verifying) &&
      (!action.resolution || action.resolution.length < 3)
    )
      throw new IntelligenceError(
        400,
        "Record a review explanation for verification or exclusion.",
      );
    if (action.matchedDocumentIds) {
      const docs = await prisma.document.count({
        where: {
          id: { in: action.matchedDocumentIds },
          teamId,
          datarooms: { some: { dataroomId } },
        },
      });
      if (docs !== new Set(action.matchedDocumentIds).size)
        throw new IntelligenceError(
          400,
          "Checklist evidence must be in this data room.",
        );
    }
    let verifiedVersionIds: string[] | undefined;
    if (verifying) {
      const matches = [
        ...new Set(action.matchedDocumentIds ?? item.matchedDocumentIds),
      ];
      const documents = await currentRoomDocuments(teamId, dataroomId);
      const versions = documents
        .filter((d) => matches.includes(d.id))
        .flatMap((d) => d.versions.filter((v) => v.isPrimary).map((v) => v.id));
      const reviewed = await prisma.auditDocument.count({
        where: {
          ...where,
          documentId: { in: matches },
          status: "COMPLETED",
          versionId: { in: versions },
        },
      });
      if (
        !matches.length ||
        versions.length !== matches.length ||
        reviewed !== matches.length
      ) {
        throw new IntelligenceError(
          400,
          "Verify only documents with a completed review of their current version.",
        );
      }
      verifiedVersionIds = versions;
    } else if (action.status || action.matchedDocumentIds || action.category) {
      verifiedVersionIds = [];
    }
    const { action: _, auditId: __, itemId: ___, ...data } = action;
    await prisma.$transaction([
      prisma.auditChecklistItem.update({
        where: { id: item.id },
        data: {
          ...data,
          verifiedVersionIds,
          dueAt:
            data.dueAt === undefined
              ? undefined
              : data.dueAt
                ? new Date(data.dueAt)
                : null,
          ...(exclusion ? { exclusionApproved: true } : {}),
        },
      }),
      review({
        action: "UPDATE_CHECKLIST",
        checklistItemId: item.id,
        reason:
          action.resolution ||
          "Checklist assignment, deadline or requirement updated.",
      }),
    ]);
  } else if (action.action === "addChecklist") {
    requireManager(role);
    await prisma.$transaction(
      async (tx) => {
        const current = await tx.dueDiligenceAudit.findUniqueOrThrow({
          where: { id: audit.id },
          select: { baseline: true },
        });
        if ((await tx.auditChecklistItem.count({ where })) >= 200)
          throw new IntelligenceError(
            400,
            "The checklist can have at most 200 requirements.",
          );
        const item = await tx.auditChecklistItem.create({
          data: {
            ...where,
            title: action.title,
            category: action.category,
            required: action.required,
            weight: action.weight,
          },
        });
        if (item.required)
          await tx.dueDiligenceAudit.update({
            where: { id: audit.id },
            data: {
              baseline: [
                ...(Array.isArray(current.baseline) ? current.baseline : []),
                item.id,
              ],
            },
          });
        await tx.intelligenceReviewDecision.create({
          data: {
            ...where,
            actorId: userId,
            action: "ADD_REQUIREMENT",
            checklistItemId: item.id,
            reason: action.title,
          },
        });
      },
      { isolationLevel: "Serializable" },
    );
  } else if (action.action === "updateFinding") {
    const finding = await prisma.auditFinding.findFirst({
      where: { ...where, id: action.findingId },
    });
    if (!finding) throw new IntelligenceError(404, "Finding not found.");
    await assertTeamAssignee(teamId, action.assigneeId, dataroomId);
    if (
      ["RESOLVED", "DISMISSED"].includes(action.status || "") &&
      (!action.resolution || action.resolution.length < 3)
    )
      throw new IntelligenceError(400, "Explain the resolution or dismissal.");
    await prisma.$transaction([
      prisma.auditFinding.update({
        where: { id: finding.id },
        data: {
          status: action.status,
          assigneeId: action.assigneeId,
          resolution: action.resolution,
          ...(action.status
            ? { reviewedById: userId, reviewedAt: new Date() }
            : {}),
        },
      }),
      review({
        action: action.comment ? "COMMENT_FINDING" : "REVIEW_FINDING",
        findingId: finding.id,
        reason:
          action.comment || action.resolution || "Reviewer assignment updated.",
      }),
    ]);
  } else if (action.action === "updateClassification") {
    const source = await prisma.auditDocument.findFirst({
      where: { ...where, id: action.auditDocumentId },
    });
    if (!source) throw new IntelligenceError(404, "Audit document not found.");
    const doc = await prisma.document.findFirst({
      where: {
        id: source.documentId,
        teamId,
        datarooms: { some: { dataroomId } },
        versions: { some: { id: source.versionId } },
      },
    });
    if (!doc)
      throw new IntelligenceError(
        404,
        "Source document is no longer available.",
      );
    const previous =
      source.classification && typeof source.classification === "object"
        ? (source.classification as Record<string, Prisma.JsonValue>)
        : {};
    await prisma.$transaction([
      prisma.auditDocument.update({
        where: { id: source.id },
        data: {
          classification: json({
            ...previous,
            category: action.category,
            confidence: 1,
            method: "reviewer",
            documentId: source.documentId,
            versionId: source.versionId,
          }),
        },
      }),
      review({ action: "CLASSIFY_DOCUMENT", reason: action.reason }),
    ]);
  } else if (action.action === "compare") {
    if (action.oldVersionId === action.newVersionId)
      throw new IntelligenceError(400, "Choose two different versions.");
    const doc = await prisma.document.findFirst({
      where: {
        id: action.documentId,
        teamId,
        datarooms: { some: { dataroomId } },
      },
      include: {
        versions: {
          where: { id: { in: [action.oldVersionId, action.newVersionId] } },
        },
      },
    });
    if (!doc || doc.versions.length !== 2)
      throw new IntelligenceError(
        404,
        "Document versions not found in this data room.",
      );
    const { extractVersionSource } = await import("../ingestion/storage");
    const { compareVersions } = await import("../comparison/compare");
    const oldVersion = doc.versions.find((v) => v.id === action.oldVersionId)!;
    const newVersion = doc.versions.find((v) => v.id === action.newVersionId)!;
    const before: SourceDocument = await extractVersionSource({
      teamId,
      dataroomId,
      documentId: doc.id,
      versionId: oldVersion.id,
      actorId: userId,
    });
    const after: SourceDocument = await extractVersionSource({
      teamId,
      dataroomId,
      documentId: doc.id,
      versionId: newVersion.id,
      actorId: userId,
    });
    const result = compareVersions(before, after);
    await prisma.auditComparison.upsert({
      where: {
        auditId_oldVersionId_newVersionId: {
          auditId: audit.id,
          oldVersionId: oldVersion.id,
          newVersionId: newVersion.id,
        },
      },
      create: {
        ...where,
        documentId: doc.id,
        oldVersionId: oldVersion.id,
        newVersionId: newVersion.id,
        result: json(result),
      },
      update: { result: json(result) },
    });
    await review({
      action: "COMPARE_VERSIONS",
      reason: `Compared versions ${oldVersion.versionNumber} and ${newVersion.versionNumber}.`,
    });
    return { comparison: result };
  } else if (action.action === "updateSettings") {
    requireManager(role);
    const current =
      audit.settings &&
      typeof audit.settings === "object" &&
      !Array.isArray(audit.settings)
        ? audit.settings
        : {};
    await prisma.$transaction(async (tx) => {
      const updated = await tx.dueDiligenceAudit.updateMany({
        where: { id: audit.id, teamId, status: { notIn: running } },
        data: {
          settings: json({
            ...current,
            externalAiEnabled: action.externalAiEnabled,
            allowExternalAI: action.externalAiEnabled,
            provider: action.provider,
            model: action.model ?? null,
            tokenBudget: action.tokenBudget,
            ...(action.notifyVersionChanges === undefined
              ? {}
              : { notifyVersionChanges: action.notifyVersionChanges }),
          }),
        },
      });
      if (!updated.count)
        throw new IntelligenceError(
          409,
          "Cancel processing before changing provider consent.",
        );
      await tx.intelligenceReviewDecision.create({
        data: {
          ...where,
          actorId: userId,
          action: "UPDATE_AI_CONSENT",
          reason: action.reason,
        },
      });
    });
  } else if (action.action === "requestDocument") {
    const item = await prisma.auditChecklistItem.findFirst({
      where: { ...where, id: action.itemId },
    });
    if (!item) throw new IntelligenceError(404, "Checklist item not found.");
    // Keep the request internal until a member explicitly publishes it to the existing Request List.
    const dedupeKey = createHash("sha256")
      .update(`request:${audit.id}:${item.id}:${action.reason}`)
      .digest("hex");
    await prisma.$transaction([
      prisma.intelligenceNotification.upsert({
        where: { teamId_dedupeKey: { teamId, dedupeKey } },
        create: {
          teamId,
          dedupeKey,
          kind: "DOCUMENT_REQUEST_DRAFT",
          title: `Request: ${item.title}`,
          body: action.reason,
          payload: {
            auditId: audit.id,
            dataroomId,
            checklistItemId: item.id,
            approvalRequired: true,
          },
        },
        update: {},
      }),
      review({
        action: "DRAFT_DOCUMENT_REQUEST",
        checklistItemId: item.id,
        reason: action.reason,
      }),
    ]);
  } else if (action.action === "deleteAudit") {
    requireManager(role);
    await prisma.$transaction(async (tx) => {
      const removed = await tx.dueDiligenceAudit.deleteMany({
        where: { id: audit.id, teamId, status: { notIn: running } },
      });
      if (!removed.count)
        throw new IntelligenceError(
          409,
          "Cancel processing before deleting an audit.",
        );
      await tx.intelligenceNotification.deleteMany({
        where: {
          teamId,
          kind: "DOCUMENT_REQUEST_DRAFT",
          payload: { path: ["auditId"], equals: audit.id },
        },
      });
    });
    return { deleted: true };
  }
  return { ok: true, auditId: audit.id };
}
