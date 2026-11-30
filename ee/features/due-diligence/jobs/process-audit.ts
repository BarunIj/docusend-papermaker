import type { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";

import prisma from "@/lib/prisma";

import { analyzeDocuments } from "../analysis";
import { classifyDocument } from "../classification/classify";
import { compareVersions } from "../comparison/compare";
import { extractFacts } from "../extraction/facts";
import {
  ExtractionError,
  extractSourceDocument,
  inferSourceContentType,
} from "../ingestion/extract-source";
import { isLocalOcrEnabled } from "../ingestion/ocr";
import { readAuthorizedVersionFile } from "../ingestion/storage";
import {
  type ReviewProviderSettings,
  reviewWithProvider,
} from "../providers/review";
import { calculateReadiness } from "../readiness/score";
import type {
  AnalysisFinding,
  ChecklistRequirement,
  DocumentClassification,
  ExtractedFact,
  SourceDocument,
} from "../types";
import {
  MAX_AUDIT_ATTEMPTS,
  PIPELINE_VERSION,
  canProcessAuditMembership,
  extractionCacheKey,
  interruptedAudit,
  retryOperation,
  verifiedEvidenceIsCurrent,
} from "./lifecycle";

type Database = Prisma.TransactionClient;
const json = (value: unknown) =>
  JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const safeError = (error: unknown) =>
  error instanceof ExtractionError
    ? `${error.code}: ${error.message}`
    : "PROCESSING_FAILED: Source processing could not complete. Check storage/provider configuration and retry.";
class LeaseLost extends Error {}
class AuditCancelled extends Error {}
class SourceChanged extends Error {}

type CachedExtraction = SourceDocument & {
  pipelineVersion?: string;
  localOcr?: boolean;
  aiReview?: { cacheKey: string; classification?: DocumentClassification };
};

const AUDIT_LIMITS = { characters: 12_000_000, chunks: 100_000, facts: 20_000 };

function providerSettings(settings: unknown): ReviewProviderSettings {
  const value =
    settings && typeof settings === "object"
      ? (settings as Record<string, unknown>)
      : {};
  return {
    allowExternalAI:
      value.externalAiEnabled === true || value.allowExternalAI === true,
    provider: value.provider === "vertex" ? "vertex" : "openai",
    ...(typeof value.model === "string" && { model: value.model }),
    tokenBudget:
      typeof value.tokenBudget === "number"
        ? Math.min(16_000, Math.max(1000, value.tokenBudget))
        : 8000,
  };
}

/** Recheck the initiating internal member and room at each unit of work and before commits. */
async function requireWorkerAccess(
  db: Database,
  audit: {
    id: string;
    teamId: string;
    dataroomId: string;
    createdById: string;
  },
  token: string,
) {
  const current = await db.dueDiligenceAudit.findFirst({
    where: { id: audit.id, teamId: audit.teamId },
    select: { leaseToken: true, cancelRequested: true, settings: true },
  });
  if (!current || current.leaseToken !== token)
    throw new LeaseLost("Audit processing lease changed");
  if (current.cancelRequested) throw new AuditCancelled("Audit cancelled");
  const [membership, room, assignment] = await Promise.all([
    db.userTeam.findUnique({
      where: {
        userId_teamId: { userId: audit.createdById, teamId: audit.teamId },
      },
      select: { status: true, role: true, blockedAt: true },
    }),
    db.dataroom.findFirst({
      where: { id: audit.dataroomId, teamId: audit.teamId },
      select: { id: true },
    }),
    db.userDataroom.findFirst({
      where: {
        userId: audit.createdById,
        teamId: audit.teamId,
        dataroomId: audit.dataroomId,
      },
      select: { userId: true },
    }),
  ]);
  if (!room || !canProcessAuditMembership(membership, Boolean(assignment)))
    throw new Error("Processing authorization no longer available");
  return current.settings;
}

async function currentVersion(
  db: Database,
  audit: { teamId: string; dataroomId: string },
  documentId: string,
  versionId: string,
) {
  return db.documentVersion.findFirst({
    where: {
      id: versionId,
      documentId,
      isPrimary: true,
      document: {
        teamId: audit.teamId,
        datarooms: { some: { dataroomId: audit.dataroomId } },
      },
    },
    include: { document: { select: { name: true } } },
  });
}

/** Hold the audit row while writing results, so an expired worker cannot commit after ownership changes. */
async function lockAuditLease(db: Database, auditId: string, token: string) {
  const result = await db.dueDiligenceAudit.updateMany({
    where: {
      id: auditId,
      leaseToken: token,
      status: "PROCESSING",
      cancelRequested: false,
    },
    data: { heartbeatAt: new Date() },
  });
  if (!result.count) {
    const cancelled = await db.dueDiligenceAudit.findFirst({
      where: { id: auditId, leaseToken: token, cancelRequested: true },
      select: { id: true },
    });
    if (cancelled) throw new AuditCancelled();
    throw new LeaseLost();
  }
}

export function claimableAudits(
  now = new Date(),
  retryFailed = false,
): Prisma.DueDiligenceAuditWhereInput {
  return {
    cancelRequested: false,
    attempts: { lt: MAX_AUDIT_ATTEMPTS },
    OR: [
      {
        status: {
          in: retryFailed ? ["QUEUED", "RETRY", "FAILED"] : ["QUEUED", "RETRY"],
        },
      },
      interruptedAudit(now),
    ],
  };
}

export async function settleInterruptedAudits(now = new Date()) {
  await prisma.dueDiligenceAudit.updateMany({
    where: {
      cancelRequested: true,
      OR: [{ status: { in: ["QUEUED", "RETRY"] } }, interruptedAudit(now)],
    },
    data: { status: "CANCELLED", completedAt: now, leaseToken: null },
  });
  await prisma.dueDiligenceAudit.updateMany({
    where: {
      ...interruptedAudit(now),
      cancelRequested: false,
      attempts: { gte: MAX_AUDIT_ATTEMPTS },
    },
    data: {
      status: "FAILED",
      completedAt: now,
      leaseToken: null,
      error:
        "Processing was interrupted repeatedly. Retry the audit to resume.",
    },
  });
}

/** Database-backed execution shared by Trigger.dev and the local worker. No HTTP fire-and-forget. */
export async function processAudit(
  auditId: string,
  options: { retryFailed?: boolean } = {},
): Promise<{ status: string; processed?: number }> {
  const token = randomUUID(),
    now = new Date();
  const claimed = await prisma.dueDiligenceAudit.updateMany({
    where: { id: auditId, ...claimableAudits(now, options.retryFailed) },
    data: {
      status: "PROCESSING",
      leaseToken: token,
      heartbeatAt: now,
      startedAt: now,
      completedAt: null,
      error: null,
      attempts: { increment: 1 },
    },
  });
  if (!claimed.count) return { status: "SKIPPED" };
  const audit = await prisma.dueDiligenceAudit.findUnique({
    where: { id: auditId },
  });
  if (!audit) return { status: "SKIPPED" };
  let cancelled = false;
  const abort = new AbortController();
  const heartbeat = setInterval(() => {
    void prisma.dueDiligenceAudit
      .findFirst({
        where: { id: auditId, leaseToken: token },
        select: { cancelRequested: true },
      })
      .then(async (current) => {
        if (!current || current.cancelRequested) {
          cancelled = Boolean(current?.cancelRequested);
          abort.abort();
          return;
        }
        await prisma.dueDiligenceAudit.updateMany({
          where: { id: auditId, leaseToken: token },
          data: { heartbeatAt: new Date() },
        });
      })
      .catch(() => abort.abort());
  }, 10_000);
  heartbeat.unref();
  try {
    await requireWorkerAccess(prisma, audit, token);
    // Refresh current inventory on retry without erasing immutable historical extractions.
    const roomDocuments = await prisma.dataroomDocument.findMany({
      where: {
        dataroomId: audit.dataroomId,
        document: { teamId: audit.teamId },
      },
      include: {
        document: {
          include: { versions: { where: { isPrimary: true }, take: 1 } },
        },
      },
      take: 201,
    });
    if (roomDocuments.length > 200)
      throw new ExtractionError(
        "DOCUMENT_LIMIT",
        "Audit exceeds 200 documents; split the review into smaller rooms",
      );
    const inventory = roomDocuments.flatMap((item) => {
      const version = item.document.versions[0];
      return version
        ? [
            {
              auditId,
              teamId: audit.teamId,
              documentId: item.documentId,
              versionId: version.id,
              documentName: item.document.name,
            },
          ]
        : [];
    });
    const currentVersionIds = inventory.map((item) => item.versionId);
    await prisma.$transaction(async (tx) => {
      await lockAuditLease(tx, auditId, token);
      await requireWorkerAccess(tx, audit, token);
      if (inventory.length)
        await tx.auditDocument.createMany({
          data: inventory,
          skipDuplicates: true,
        });
      await tx.auditDocument.updateMany({
        where: {
          auditId,
          teamId: audit.teamId,
          versionId: { notIn: currentVersionIds },
          status: { not: "STALE" },
        },
        data: {
          status: "STALE",
          error: "Source no longer current in this room",
        },
      });
    });
    const rows = await prisma.auditDocument.findMany({
      where: {
        auditId,
        teamId: audit.teamId,
        versionId: { in: currentVersionIds },
      },
      orderBy: { createdAt: "asc" },
    });
    const localOcr = isLocalOcrEnabled();
    const remaining = { ...AUDIT_LIMITS };
    let processed = 0;
    let failures = roomDocuments.length - inventory.length;
    for (const row of rows) {
      abort.signal.throwIfAborted();
      const settings = providerSettings(
        await requireWorkerAccess(prisma, audit, token),
      );
      const version = await currentVersion(
        prisma,
        audit,
        row.documentId,
        row.versionId,
      );
      if (!version) {
        await prisma.$transaction(async (tx) => {
          await lockAuditLease(tx, auditId, token);
          await requireWorkerAccess(tx, audit, token);
          await tx.auditDocument.updateMany({
            where: { id: row.id, teamId: audit.teamId },
            data: {
              status: "STALE",
              error: "Source no longer current in this room",
            },
          });
        });
        failures++;
        continue;
      }
      try {
        await prisma.$transaction(async (tx) => {
          await lockAuditLease(tx, auditId, token);
          await tx.auditDocument.updateMany({
            where: { id: row.id, teamId: audit.teamId },
            data: { status: "PROCESSING", error: null },
          });
        });
        const bytes = await retryOperation(
          async () => {
            await requireWorkerAccess(prisma, audit, token);
            if (
              !(await currentVersion(
                prisma,
                audit,
                row.documentId,
                row.versionId,
              ))
            )
              throw new SourceChanged();
            await prisma.auditDocument.updateMany({
              where: { id: row.id, teamId: audit.teamId },
              data: { attempts: { increment: 1 } },
            });
            return readAuthorizedVersionFile({
              teamId: audit.teamId,
              documentId: row.documentId,
              file: version.originalFile || version.file,
              storageType: version.storageType,
              signal: abort.signal,
            });
          },
          {
            signal: abort.signal,
            shouldRetry: (error) =>
              !(
                error instanceof SourceChanged ||
                error instanceof LeaseLost ||
                error instanceof AuditCancelled ||
                error instanceof ExtractionError
              ),
          },
        );
        const hash = createHash("sha256").update(bytes).digest("hex");
        const key = extractionCacheKey(hash, {
          ...settings,
          aiEnabled: settings.allowExternalAI,
        });
        const previous = await prisma.auditDocument.findFirst({
          where: {
            teamId: audit.teamId,
            documentId: row.documentId,
            versionId: row.versionId,
            contentHash: hash,
            processedAt: { not: null },
          },
          select: { id: true, extraction: true },
          orderBy: { processedAt: "desc" },
        });
        const cached = previous?.extraction as CachedExtraction | null;
        const usedCache = Boolean(
          cached?.pipelineVersion === PIPELINE_VERSION &&
          cached.localOcr === localOcr &&
          cached.hash === hash &&
          cached.documentId === row.documentId &&
          cached.versionId === row.versionId &&
          Array.isArray(cached.chunks),
        );
        // Share the parsed source, never another audit's human labels or external AI decisions.
        const source: SourceDocument =
          usedCache && cached
            ? {
                documentId: row.documentId,
                versionId: row.versionId,
                documentName: row.documentName,
                hash,
                chunks: cached.chunks,
                warnings: cached.warnings,
                textRequiresReview: cached.textRequiresReview,
              }
            : await extractSourceDocument(
                {
                  bytes,
                  contentType: inferSourceContentType(
                    bytes,
                    version.originalFile || version.file,
                    version.contentType,
                  ),
                  documentId: row.documentId,
                  versionId: row.versionId,
                  documentName: row.documentName,
                },
                { signal: abort.signal, localOcr },
              );
        const cachedReview =
          settings.allowExternalAI &&
          usedCache &&
          previous?.id === row.id &&
          cached?.aiReview?.cacheKey === key
            ? cached.aiReview
            : undefined;
        let classification =
          cachedReview?.classification ?? classifyDocument(source);
        let facts = extractFacts(source);
        let aiReview = cachedReview;
        let usage = { inputTokens: 0, outputTokens: 0 };
        const reviewWarnings: string[] = [];
        const characters = source.chunks.reduce(
          (sum, chunk) => sum + chunk.text.length,
          0,
        );
        if (
          characters > remaining.characters ||
          source.chunks.length > remaining.chunks ||
          facts.length > remaining.facts
        )
          throw new ExtractionError(
            "AUDIT_TEXT_LIMIT",
            "Audit evidence budget reached. Split the review into smaller rooms.",
          );
        const reviewSource = {
          ...source,
          chunks: source.chunks.filter((chunk) => !chunk.ocr),
        };
        if (
          settings.allowExternalAI &&
          reviewSource.chunks.length &&
          !cachedReview
        ) {
          try {
            // Explicit audit/workspace consent is checked again immediately before transport.
            const latestSettings = providerSettings(
              await requireWorkerAccess(prisma, audit, token),
            );
            if (!latestSettings.allowExternalAI)
              throw new Error("External AI authorization revoked");
            if (
              !(await currentVersion(
                prisma,
                audit,
                row.documentId,
                row.versionId,
              ))
            )
              throw new SourceChanged();
            const reviewed = await reviewWithProvider(
              reviewSource,
              latestSettings,
              abort.signal,
            );
            classification = reviewed.classification || classification;
            facts = [
              ...new Map(
                [...facts, ...reviewed.facts].map((fact) => [fact.id, fact]),
              ).values(),
            ];
            aiReview = {
              cacheKey: extractionCacheKey(hash, {
                ...latestSettings,
                aiEnabled: true,
              }),
              classification: reviewed.classification,
            };
            usage = reviewed.usage;
            reviewWarnings.push(...reviewed.warnings);
          } catch (error) {
            if (
              error instanceof LeaseLost ||
              error instanceof AuditCancelled ||
              error instanceof SourceChanged ||
              abort.signal.aborted
            )
              throw error;
            reviewWarnings.push(
              "Optional AI review could not complete; deterministic evidence is available and model-assisted review requires attention.",
            );
          }
        }
        const status =
          source.chunks.length && !source.textRequiresReview
            ? "COMPLETED"
            : "NEEDS_HUMAN_REVIEW";
        if (status !== "COMPLETED" || (settings.allowExternalAI && !aiReview))
          failures++;
        await prisma.$transaction(async (tx) => {
          await lockAuditLease(tx, auditId, token);
          await requireWorkerAccess(tx, audit, token);
          const current = await currentVersion(
            tx,
            audit,
            row.documentId,
            row.versionId,
          );
          if (
            !current ||
            current.file !== version.file ||
            current.originalFile !== version.originalFile ||
            current.updatedAt.getTime() !== version.updatedAt.getTime()
          )
            throw new SourceChanged();
          const existing = await tx.auditDocument.findFirst({
            where: { id: row.id, teamId: audit.teamId },
            select: { classification: true },
          });
          const manual =
            existing?.classification as unknown as DocumentClassification | null;
          await tx.auditDocument.updateMany({
            where: { id: row.id, teamId: audit.teamId },
            data: {
              status,
              contentHash: hash,
              processedAt: new Date(),
              extraction: json({
                ...source,
                pipelineVersion: PIPELINE_VERSION,
                localOcr,
                aiReview,
                reviewWarnings,
                usage,
                cacheUsed: usedCache,
              }),
              classification: json(
                manual?.method === "reviewer" ? manual : classification,
              ),
              facts: json(facts),
              error:
                status === "NEEDS_HUMAN_REVIEW"
                  ? "Text extraction requires review against the original document."
                  : (reviewWarnings[0] ?? null),
            },
          });
        });
        remaining.characters -= characters;
        remaining.chunks -= source.chunks.length;
        remaining.facts -= facts.length;
        // Compare against a real previously extracted historical version, never overwrite it.
        const old = await prisma.auditDocument.findFirst({
          where: {
            teamId: audit.teamId,
            documentId: row.documentId,
            versionId: { not: row.versionId },
            status: "COMPLETED",
          },
          orderBy: { processedAt: "desc" },
        });
        if (old?.extraction && source.chunks.length) {
          const oldSource = old.extraction as unknown as SourceDocument;
          if (Array.isArray(oldSource.chunks))
            await prisma.$transaction(async (tx) => {
              await lockAuditLease(tx, auditId, token);
              await requireWorkerAccess(tx, audit, token);
              if (
                !(await currentVersion(
                  tx,
                  audit,
                  row.documentId,
                  row.versionId,
                ))
              )
                throw new SourceChanged();
              const oldVersion = await tx.documentVersion.findFirst({
                where: {
                  id: old.versionId,
                  documentId: row.documentId,
                  versionNumber: { lt: version.versionNumber },
                },
              });
              if (!oldVersion) return;
              await tx.auditComparison.upsert({
                where: {
                  auditId_oldVersionId_newVersionId: {
                    auditId,
                    oldVersionId: old.versionId,
                    newVersionId: row.versionId,
                  },
                },
                create: {
                  auditId,
                  teamId: audit.teamId,
                  documentId: row.documentId,
                  oldVersionId: old.versionId,
                  newVersionId: row.versionId,
                  result: json(compareVersions(oldSource, source)),
                },
                update: {},
              });
            });
        }
      } catch (error) {
        if (
          error instanceof LeaseLost ||
          error instanceof AuditCancelled ||
          abort.signal.aborted
        )
          throw error;
        failures++;
        await prisma.$transaction(async (tx) => {
          await lockAuditLease(tx, auditId, token);
          await requireWorkerAccess(tx, audit, token);
          const data =
            error instanceof SourceChanged
              ? {
                  status: "STALE",
                  error:
                    "Source changed while processing. Retry to analyze the current version.",
                }
              : { status: "FAILED", error: safeError(error) };
          await tx.auditDocument.updateMany({
            where: { id: row.id, teamId: audit.teamId },
            data,
          });
        });
      }
      processed++;
      await prisma.dueDiligenceAudit.updateMany({
        where: { id: auditId, leaseToken: token },
        data: {
          progress: Math.min(
            90,
            Math.round((processed / Math.max(1, rows.length)) * 90),
          ),
          heartbeatAt: new Date(),
        },
      });
    }
    await prisma.$transaction(
      async (tx) => {
        await lockAuditLease(tx, auditId, token);
        await requireWorkerAccess(tx, audit, token);
        const current = await tx.documentVersion.findMany({
          where: {
            id: { in: currentVersionIds },
            isPrimary: true,
            document: {
              teamId: audit.teamId,
              datarooms: { some: { dataroomId: audit.dataroomId } },
            },
          },
          select: { id: true, documentId: true },
        });
        const eligible = new Map(
          current.map((version) => [version.documentId, version.id]),
        );
        const documents = await tx.auditDocument.findMany({
          where: {
            auditId,
            teamId: audit.teamId,
            versionId: { in: currentVersionIds },
          },
        });
        const sources: SourceDocument[] = [],
          classifications: DocumentClassification[] = [],
          facts: ExtractedFact[] = [];
        for (const document of documents) {
          if (eligible.get(document.documentId) !== document.versionId) {
            await tx.auditDocument.updateMany({
              where: { id: document.id, teamId: audit.teamId },
              data: { status: "STALE" },
            });
            if (document.status !== "STALE") failures++;
            continue;
          }
          if (
            !["COMPLETED", "NEEDS_HUMAN_REVIEW"].includes(document.status) ||
            !document.extraction
          )
            continue;
          sources.push(document.extraction as unknown as SourceDocument);
          if (document.classification)
            classifications.push(
              document.classification as unknown as DocumentClassification,
            );
          if (Array.isArray(document.facts))
            facts.push(...(document.facts as unknown as ExtractedFact[]));
        }
        const checklist = await tx.auditChecklistItem.findMany({
          where: { auditId, teamId: audit.teamId },
        });
        const completed = new Map(
          documents
            .filter(
              (document) =>
                document.status === "COMPLETED" &&
                eligible.get(document.documentId) === document.versionId,
            )
            .map((document) => [document.documentId, document.versionId]),
        );
        const invalidVerification = new Set<string>();
        const originals = new Map(checklist.map((item) => [item.id, item]));
        const baselineRequiredIds = Array.isArray(audit.baseline)
          ? audit.baseline.filter((id): id is string => typeof id === "string")
          : [];
        const items: ChecklistRequirement[] = checklist.map((item) => {
          if (
            ["VERIFIED", "VERIFIED_BY_REVIEWER"].includes(item.status) &&
            !verifiedEvidenceIsCurrent(
              item.matchedDocumentIds,
              item.verifiedVersionIds,
              completed,
            )
          )
            invalidVerification.add(item.id);
          return {
            id: item.id,
            title: item.title,
            category: item.category as ChecklistRequirement["category"],
            required: item.required,
            weight: item.weight,
            status: invalidVerification.has(item.id)
              ? "NEEDS_HUMAN_REVIEW"
              : (item.status as ChecklistRequirement["status"]),
            documentIds: item.matchedDocumentIds,
            exclusionApproved: item.exclusionApproved,
            reviewReason: item.resolution,
          };
        });
        const result = analyzeDocuments(sources, {
          checklist: items,
          classifications,
          facts,
          baselineRequiredIds,
        });
        const reconciled = result.checklist.map((item) => ({
          ...item,
          status:
            invalidVerification.has(item.id) && item.status === "PRESENT"
              ? ("NEEDS_HUMAN_REVIEW" as const)
              : item.status,
        }));
        const savedItems = [];
        for (const item of reconciled) {
          const original = originals.get(item.id)!;
          if (
            invalidVerification.has(item.id) ||
            original.status !== item.status ||
            JSON.stringify(original.matchedDocumentIds) !==
              JSON.stringify(item.documentIds)
          ) {
            const update = await tx.auditChecklistItem.updateMany({
              where: {
                id: item.id,
                auditId,
                teamId: audit.teamId,
                updatedAt: original.updatedAt,
              },
              data: {
                status: item.status,
                matchedDocumentIds: item.documentIds,
                ...(invalidVerification.has(item.id) && {
                  verifiedVersionIds: [],
                }),
              },
            });
            if (!update.count) continue; // A reviewer saved a concurrent decision.
          }
          savedItems.push(item);
        }
        // Automatically generated claims absent from this run become stale, preserving history/review decisions.
        await tx.auditFinding.updateMany({
          where: {
            auditId,
            teamId: audit.teamId,
            fingerprint: {
              notIn: result.findings.map((finding) => finding.id),
            },
            status: { notIn: ["RESOLVED", "DISMISSED"] },
          },
          data: { stale: true, status: "STALE" },
        });
        for (const finding of result.findings) {
          const prior = await tx.auditFinding.findUnique({
            where: {
              auditId_fingerprint: { auditId, fingerprint: finding.id },
            },
            select: { status: true },
          });
          await tx.auditFinding.upsert({
            where: {
              auditId_fingerprint: { auditId, fingerprint: finding.id },
            },
            create: {
              auditId,
              teamId: audit.teamId,
              fingerprint: finding.id,
              title: finding.title,
              kind: finding.kind,
              severity: finding.severity,
              description: finding.description,
              confidence: finding.confidence,
              certainty: finding.certainty,
              recommendation: finding.recommendation,
              evidence: json(finding.evidence),
              sourceVersionIds: [
                ...new Set(finding.evidence.map((item) => item.versionId)),
              ],
            },
            update: {
              title: finding.title,
              description: finding.description,
              severity: finding.severity,
              evidence: json(finding.evidence),
              sourceVersionIds: [
                ...new Set(finding.evidence.map((item) => item.versionId)),
              ],
              confidence: finding.confidence,
              certainty: finding.certainty,
              recommendation: finding.recommendation,
              stale: false,
              ...(prior?.status === "STALE" && { status: "OPEN" }),
            },
          });
        }
        const findings = await tx.auditFinding.findMany({
          where: { auditId, teamId: audit.teamId },
        });
        const readiness = calculateReadiness({
          items: savedItems,
          findings: findings.map((finding) => ({
            severity: finding.severity as AnalysisFinding["severity"],
            status: finding.status as AnalysisFinding["status"],
          })),
          documents: [...completed.keys()].map((documentId) => ({
            documentId,
            status: "COMPLETED",
          })),
          baselineRequiredIds,
        });
        await tx.dueDiligenceAudit.updateMany({
          where: { id: auditId, leaseToken: token },
          data: {
            status: failures ? "COMPLETED_WITH_ERRORS" : "COMPLETED",
            progress: 100,
            readiness: json(readiness),
            completedAt: new Date(),
            heartbeatAt: new Date(),
            leaseToken: null,
          },
        });
      },
      { timeout: 30_000 },
    );
    return {
      status: failures ? "COMPLETED_WITH_ERRORS" : "COMPLETED",
      processed,
    };
  } catch (error) {
    if (error instanceof LeaseLost) return { status: "LEASE_LOST" };
    const status =
      cancelled || error instanceof AuditCancelled ? "CANCELLED" : "FAILED";
    await prisma.$transaction(async (tx) => {
      const outcome = await tx.dueDiligenceAudit.updateMany({
        where: { id: auditId, leaseToken: token },
        data: {
          status,
          error: status === "CANCELLED" ? null : safeError(error),
          leaseToken: null,
          completedAt: new Date(),
        },
      });
      if (outcome.count)
        await tx.auditDocument.updateMany({
          where: {
            auditId,
            teamId: audit.teamId,
            status: { in: ["QUEUED", "PROCESSING"] },
          },
          data: { status },
        });
    });
    return { status };
  } finally {
    clearInterval(heartbeat);
    abort.abort();
  }
}

export async function enqueueAudit(
  auditId: string,
): Promise<{ mode: "trigger" | "local-worker"; status: string }> {
  if (process.env.TRIGGER_SECRET_KEY) {
    const { tasks } = await import("@trigger.dev/sdk");
    await tasks.trigger(
      "process-due-diligence-audit",
      { auditId },
      { idempotencyKey: `audit:${auditId}:${Date.now()}` },
    );
    return { mode: "trigger", status: "QUEUED" };
  }
  return { mode: "local-worker", status: "QUEUED" };
}
