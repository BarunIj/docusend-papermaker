import { waitUntil } from "@vercel/functions";

import { TeamError, errorhandler } from "@/lib/errorHandler";
import { getFile } from "@/lib/files/get-file";
import prisma from "@/lib/prisma";
import { getAgreementResponseSignedState } from "@/lib/signing/agreements";
import { verifyStoredCertificate } from "@/lib/signing/clickwrap-integrity";
import { getEnvelopeSignedDownloadUrl } from "@/lib/signing/envelopes";
import { mirrorSignedAgreementToStorage } from "@/lib/signing/mirror";
import { withAgreementResponses } from "@/lib/signing/response-access";
import { buildContentDisposition } from "@/lib/utils";

// `waitUntil` requires response streaming to be enabled on Pages API routes.
export const config = {
  supportsResponseStreaming: true,
};

export default withAgreementResponses(async ({ req, res, where }) => {
  const { responseId } = req.query;
  if (typeof responseId !== "string" || !responseId) {
    return res.status(400).json({ error: "Missing response ID" });
  }
  try {
    const agreementResponse = await prisma.agreementResponse.findFirst({
      where: { ...where, id: responseId },
      select: {
        id: true,
        signingStatus: true,
        signingExternalId: true,
        signingEnvelopeId: true,
        signingDocumentId: true,
        agreementId: true,
        linkId: true,
        clickwrapRevision: true,
        clickwrapCertificate: true,
        clickwrapCertificateMac: true,
        signedFileKey: true,
        signedFileName: true,
        signedFileStorageType: true,
        agreement: {
          select: {
            name: true,
          },
        },
        view: {
          select: {
            viewerEmail: true,
            viewerName: true,
          },
        },
      },
    });

    if (!agreementResponse) {
      return res.status(404).json({ error: "Signed agreement was not found." });
    }

    if (!getAgreementResponseSignedState(agreementResponse.signingStatus)) {
      throw new TeamError("Signed agreement is not ready yet.");
    }

    const fallbackName = buildFallbackFilename({
      agreementName: agreementResponse.agreement.name,
      viewerName: agreementResponse.view?.viewerName,
      viewerEmail: agreementResponse.view?.viewerEmail,
    });

    if (agreementResponse.clickwrapCertificate) {
      if (!(await verifyStoredCertificate(agreementResponse))) {
        return res.status(409).json({
          error:
            "Could not verify this NDA certificate. Check the signing keys and stored record.",
        });
      }
      const filename = agreementResponse.signedFileName ?? fallbackName;
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader(
        "Content-Disposition",
        buildContentDisposition(filename, filename),
      );
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      return res.send(Buffer.from(agreementResponse.clickwrapCertificate));
    }

    // Fast path: serve the webhook-mirrored PDF straight from our own storage, with zero Documenso traffic.
    if (
      agreementResponse.signedFileKey &&
      agreementResponse.signedFileStorageType
    ) {
      const filename = agreementResponse.signedFileName || fallbackName;
      const url = await getFile({
        type: agreementResponse.signedFileStorageType,
        data: agreementResponse.signedFileKey,
        isDownload: true,
        responseContentDisposition: buildContentDisposition(filename, filename),
      });
      return res.redirect(302, url);
    }

    if (!agreementResponse.signingEnvelopeId) {
      throw new TeamError("Signed agreement envelope could not be found.");
    }

    // Fallback for responses not yet mirrored: a single keyed Documenso call.
    const { url: downloadUrl } = await getEnvelopeSignedDownloadUrl({
      envelopeId: agreementResponse.signingEnvelopeId,
      documentId: agreementResponse.signingDocumentId,
    });

    // Best-effort mirror so the next click serves from our storage; the user doesn't wait for it.
    waitUntil(
      mirrorSignedAgreementToStorage({
        agreementResponseId: agreementResponse.id,
      }).catch((error) => {
        console.error(
          "[signing] background mirror during download fallback failed",
          error,
        );
      }),
    );

    // Redirect to the short-lived pre-signed URL instead of streaming bytes back through this function.
    return res.redirect(302, downloadUrl);
  } catch (error) {
    return errorhandler(error, res);
  }
});

const sanitizeSegment = (value: string, max: number) =>
  value
    .replace(/[^a-z0-9\-_]/gi, "_")
    .toLowerCase()
    .substring(0, max);

const buildFallbackFilename = ({
  agreementName,
  viewerName,
  viewerEmail,
}: {
  agreementName: string;
  viewerName?: string | null;
  viewerEmail?: string | null;
}) => {
  const safeName = sanitizeSegment(agreementName, 50) || "agreement";
  const signerSlug = sanitizeSegment(viewerName || viewerEmail || "", 40);

  return signerSlug
    ? `${safeName}_signed_${signerSlug}.pdf`
    : `${safeName}_signed.pdf`;
};
