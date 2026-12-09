import { withTeamApi } from "@/lib/api/auth/with-session-team";
import { assertDocumentAccess } from "@/lib/api/rbac/entitlements";
import { errorhandler } from "@/lib/errorHandler";
import prisma from "@/lib/prisma";

const select = {
  id: true,
  status: true,
  createdAt: true,
  updatedAt: true,
  _count: { select: { redactions: true } },
} as const;

export default withTeamApi(
  async ({ req, res, teamId, userId, role, allowedDataroomIds }) => {
    res.setHeader("Cache-Control", "private, no-store");
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return res.status(405).json({ error: "Method not allowed" });
    }
    const { id: documentId, jobId } = req.query;
    if (
      typeof documentId !== "string" ||
      !documentId ||
      documentId.length > 128 ||
      (jobId !== undefined &&
        (typeof jobId !== "string" || !jobId || jobId.length > 128))
    ) {
      return res
        .status(400)
        .json({ error: "Invalid document or job identifier" });
    }

    try {
      const allowed = await assertDocumentAccess({
        role,
        userId,
        teamId,
        documentId,
        allowedIds: allowedDataroomIds,
      });
      if (!allowed) return res.status(403).json({ error: "Forbidden" });

      const document = await prisma.document.findFirst({
        where: { id: documentId, teamId },
        select: { id: true },
      });
      if (!document)
        return res.status(404).json({ error: "Document not found" });

      // Keep custom terms, text previews, provider errors and file URLs out of this API.
      if (jobId) {
        const job = await prisma.documentRedactionJob.findFirst({
          where: { id: jobId, documentId, teamId },
          select,
        });
        if (!job)
          return res.status(404).json({ error: "Redaction job not found" });
        return res.status(200).json({ jobs: [job] });
      }
      const jobs = await prisma.documentRedactionJob.findMany({
        where: { documentId, teamId },
        select,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 100,
      });
      return res.status(200).json({ jobs });
    } catch (error) {
      errorhandler(error, res);
    }
  },
  { requiredPermissions: ["datarooms.read"] },
);
