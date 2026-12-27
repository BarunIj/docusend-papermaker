import { NextApiRequest, NextApiResponse } from "next";

import { LinkType } from "@prisma/client";

import {
  DOWNLOAD_SETUP_ERROR,
  annotationService,
} from "@/lib/api/links/download-protection";
import { prepareProtectedDownload } from "@/lib/api/links/prepare-protected-download";
import { verifyDataroomSessionInPagesRouter } from "@/lib/auth/dataroom-auth";
import { verifyLinkSessionInPagesRouter } from "@/lib/auth/link-session";
import { getFile } from "@/lib/files/get-file";
import { notifyDocumentDownload } from "@/lib/integrations/slack/events";
import { canViewPaidDocument } from "@/lib/paywall/paywall-service";
import prisma from "@/lib/prisma";
import { scheduleHotLeadCheck } from "@/lib/tracking/schedule-hot-lead";
import {
  buildAttachmentDispositionForName,
  getFileNameWithPdfExtension,
} from "@/lib/utils";
import { getDownloadWatermark } from "@/lib/utils/forensic-watermark";
import { ensureFileExtension } from "@/lib/utils/get-content-type";
import { getIpAddress } from "@/lib/utils/ip";

// This function can run for a maximum of 300 seconds
export const config = {
  maxDuration: 300,
};

export default async function handle(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (req.method === "POST") {
    // POST /api/links/download
    const { linkId, viewId } = req.body as { linkId: string; viewId: string };

    try {
      const view = await prisma.view.findUnique({
        where: {
          id: viewId,
          linkId: linkId,
        },
        select: {
          id: true,
          dataroomId: true,
          dataroomViewId: true,
          viewedAt: true,
          viewerEmail: true,
          link: {
            select: {
              id: true,
              paywall: { select: { enabled: true } },
              linkType: true,
              emailAuthenticated: true,
              allowDownload: true,
              expiresAt: true,
              isArchived: true,
              deletedAt: true,
              enableWatermark: true,
              enableScreenshotProtection: true,
              watermarkConfig: true,
              name: true,
            },
          },
          document: {
            select: {
              id: true,
              teamId: true,
              downloadOnly: true,
              name: true,
              versions: {
                where: { isPrimary: true },
                select: {
                  type: true,
                  file: true,
                  storageType: true,
                  numPages: true,
                  originalFile: true,
                  contentType: true,
                },
                take: 1,
              },
            },
          },
        },
      });

      // if view does not exist, we should not allow the download
      if (!view) {
        return res.status(404).json({ error: "Error downloading" });
      }

      if (
        view.link.paywall?.enabled &&
        !(await canViewPaidDocument(view.link.id, req.headers.cookie ?? null))
      ) {
        return res.status(402).json({ error: "Payment required." });
      }
      if (view.link.linkType === LinkType.DATAROOM_LINK) {
        const session = await verifyDataroomSessionInPagesRouter(
          req,
          linkId,
          view.dataroomId ?? "",
        );
        if (!session) {
          return res
            .status(401)
            .json({ error: "Session required to download" });
        }

        if (!view.dataroomViewId || session.viewId !== view.dataroomViewId) {
          return res.status(403).json({ error: "Error downloading" });
        }

        if (view.link.emailAuthenticated && !session.verified) {
          return res.status(403).json({ error: "Error downloading" });
        }
      } else if (view.link.linkType === LinkType.DOCUMENT_LINK) {
        const session = await verifyLinkSessionInPagesRouter(req, linkId);
        if (!session) {
          return res
            .status(401)
            .json({ error: "Session required to download" });
        }

        if (
          session.linkType !== LinkType.DOCUMENT_LINK ||
          session.viewId !== view.id ||
          session.documentId !== view.document?.id
        ) {
          return res.status(403).json({ error: "Error downloading" });
        }

        if (view.link.emailAuthenticated && !session.verified) {
          return res.status(403).json({ error: "Error downloading" });
        }
      }

      // if document is downloadOnly, always allow. Otherwise, check link settings.
      if (!view.document?.downloadOnly && !view.link.allowDownload) {
        return res.status(403).json({ error: "Error downloading" });
      }

      // if link is archived, we should not allow the download
      if (view.link.isArchived) {
        return res.status(403).json({ error: "Error downloading" });
      }

      // if link is deleted, we should not allow the download
      if (view.link.deletedAt) {
        return res.status(403).json({ error: "Error downloading" });
      }

      // if link is expired, we should not allow the download
      if (view.link.expiresAt && view.link.expiresAt < new Date()) {
        return res.status(403).json({ error: "Error downloading" });
      }

      // if document is a Notion document, we should not allow the download
      if (view.document!.versions[0].type === "notion") {
        return res.status(403).json({ error: "Error downloading" });
      }

      // if viewedAt is longer than 30 mins ago, we should not allow the download for document links and 23 hours ago for dataroom links
      if (
        (view.link.linkType === LinkType.DOCUMENT_LINK &&
          view.viewedAt < new Date(Date.now() - 30 * 60 * 1000)) ||
        (view.link.linkType === LinkType.DATAROOM_LINK &&
          view.viewedAt < new Date(Date.now() - 23 * 60 * 60 * 1000))
      ) {
        return res.status(403).json({ error: "Error downloading" });
      }

      const recordDownload = async () => {
        await prisma.view.update({
          where: { id: viewId },
          data: { downloadedAt: new Date() },
        });

        scheduleHotLeadCheck(viewId);
        if (view.document?.teamId) {
          try {
            await notifyDocumentDownload({
              teamId: view.document.teamId,
              documentId: view.document.id,
              dataroomId: undefined,
              linkId,
              viewerEmail: view.viewerEmail ?? undefined,
              viewerId: undefined,
            });
          } catch (error) {
            console.error("Error sending Slack notification:", error);
          }
        }
      };

      const watermarkConfig = getDownloadWatermark(
        view.link,
        getIpAddress(req.headers, req.socket?.remoteAddress ?? ""),
        view.viewedAt,
      );
      const versionType = view.document!.versions[0].type;
      if (
        watermarkConfig &&
        (versionType === "pdf" || versionType === "image") &&
        !annotationService()
      ) {
        return res.status(503).json({ error: DOWNLOAD_SETUP_ERROR });
      }
      const file =
        watermarkConfig && view.document!.versions[0].type === "pdf"
          ? view.document!.versions[0].file
          : (view.document!.versions[0].originalFile ??
            view.document!.versions[0].file);

      // Pre-compute the user-facing filename (renamed doc name + correct
      // extension). Pass it as ResponseContentDisposition so the browser
      // uses our name even when downloading via direct presigned URL.
      const desiredFileName = ensureFileExtension({
        name: view.document!.name,
        contentType: view.document!.versions[0].contentType,
        type: view.document!.versions[0].type,
      });

      const downloadUrl = await getFile({
        type: view.document!.versions[0].storageType,
        data: file,
        isDownload: true,
        responseContentDisposition: desiredFileName
          ? buildAttachmentDispositionForName(desiredFileName)
          : undefined,
      });

      if (
        (versionType === "pdf" || versionType === "image") &&
        watermarkConfig
      ) {
        const rendered = await prepareProtectedDownload({
          url: downloadUrl,
          fileType: versionType,
          numPages: view.document!.versions[0].numPages,
          watermarkConfig,
          originalFileName: view.document!.name,
          viewerData: {
            email: view.viewerEmail,
            date: view.viewedAt.toLocaleDateString(),
            time: view.viewedAt.toLocaleTimeString(),
            ipAddress: getIpAddress(
              req.headers,
              req.socket?.remoteAddress ?? "unavailable",
            ),
            link: view.link.name,
          },
        });
        if ("error" in rendered) {
          return res.status(rendered.status).json({ error: rendered.error });
        }
        const pdfBuffer = rendered.pdf;
        await recordDownload();

        res.setHeader("Content-Type", "application/pdf");
        res.setHeader(
          "Content-Disposition",
          buildAttachmentDispositionForName(
            getFileNameWithPdfExtension(view.document!.name),
          ),
        );
        res.setHeader("Content-Length", pdfBuffer.length);

        // Send the watermarked buffer directly
        return res.send(pdfBuffer);
      }

      if (!downloadUrl)
        return res.status(502).json({ error: "Download unavailable" });
      await recordDownload();
      return res.status(200).json({
        downloadUrl,
        fileName: desiredFileName,
      });
    } catch (error) {
      return res.status(500).json({
        message: "Internal Server Error",
      });
    }
  }

  // We only allow POST requests
  res.setHeader("Allow", ["POST"]);
  return res.status(405).end(`Method ${req.method} Not Allowed`);
}
