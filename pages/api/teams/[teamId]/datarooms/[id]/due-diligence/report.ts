import type { NextApiRequest, NextApiResponse } from "next";

import { auditView } from "@/ee/features/due-diligence/api/service";
import {
  type AuditReport,
  auditReportCsv,
  auditReportPdf,
} from "@/ee/features/due-diligence/reports/export";
import type {
  AnalysisFinding,
  ChecklistRequirement,
  ReadinessResult,
} from "@/ee/features/due-diligence/types";
import {
  IntelligenceError,
  consumeIntelligenceRateLimit,
} from "@/ee/features/intelligence/security";

import { withTeamApi } from "@/lib/api/auth/with-session-team";

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).end();
  }
  return withTeamApi(
    async (ctx) => {
      try {
        const roomId = typeof req.query.id === "string" ? req.query.id : "";
        const auditId =
          typeof req.query.auditId === "string" ? req.query.auditId : undefined;
        const format = req.query.format;
        if (
          !roomId ||
          roomId.length > 128 ||
          (auditId && auditId.length > 128) ||
          (format !== "pdf" && format !== "csv")
        ) {
          throw new IntelligenceError(
            400,
            "Choose a data room and PDF or CSV export.",
          );
        }
        if (
          !(await consumeIntelligenceRateLimit(
            ctx.teamId,
            ctx.userId,
            "audit-export",
            10,
          ))
        )
          return res
            .status(429)
            .json({ error: "Too many report exports. Try again in a minute." });
        const view = await auditView(ctx.teamId, roomId, auditId);
        if (!view.audit) throw new IntelligenceError(404, "Audit not found.");
        const report: AuditReport = {
          auditId: view.audit.id,
          title: view.audit.title,
          dataroomName: view.room.name,
          generatedAt: new Date().toISOString(),
          documents: view.documents.map((d) => ({
            documentId: d.documentId,
            documentName: d.name,
            versionId: d.versionId,
            status: d.status,
            category:
              d.classification &&
              typeof d.classification === "object" &&
              "category" in d.classification
                ? String(d.classification.category)
                : undefined,
          })),
          checklist: view.checklist.map((i) => ({
            ...i,
            category: i.category as ChecklistRequirement["category"],
            status: i.status as ChecklistRequirement["status"],
            documentIds: i.matchedDocumentIds,
            assignedTo: i.assigneeId,
            deadline: i.dueAt?.toISOString(),
            reviewReason: i.resolution,
          })),
          findings: view.findings.map((f) => ({
            ...f,
            status: f.stale ? "STALE" : f.status,
          })) as unknown as AnalysisFinding[],
          readiness: view.audit.readiness as ReadinessResult,
          reviewHistory: view.reviews.map((r) => ({
            at: r.createdAt.toISOString(),
            actor: r.actorId,
            action: r.action,
            reason: r.reason,
          })),
        };
        // Recheck active membership via wrapper for this request and current source scope in auditView.
        const body =
          format === "pdf"
            ? Buffer.from(await auditReportPdf(report))
            : auditReportCsv(report);
        res.setHeader(
          "Content-Type",
          format === "pdf" ? "application/pdf" : "text/csv; charset=utf-8",
        );
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="audit-${view.audit.id}.${format}"`,
        );
        return res.status(200).send(body);
      } catch (error) {
        if (error instanceof IntelligenceError)
          return res.status(error.status).json({ error: error.message });
        return res.status(500).json({
          error:
            "The report could not be generated. Try again after processing completes.",
        });
      }
    },
    { requiredPermissions: ["datarooms.read"], dataroomParam: "id" },
  )(req, res);
}
