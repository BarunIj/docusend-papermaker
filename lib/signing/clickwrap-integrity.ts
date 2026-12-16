import type { AgreementResponse } from "@prisma/client";
import { createHmac, timingSafeEqual } from "node:crypto";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  decodePDFRawStream,
} from "pdf-lib";

type Receipt = Pick<
  AgreementResponse,
  "id" | "agreementId" | "linkId" | "clickwrapRevision" | "clickwrapCertificate"
>;

export function currentSigningKey() {
  return process.env.CLICKWRAP_SIGNING_KEY || process.env.NEXTAUTH_SECRET;
}

function verificationKeys() {
  const keys = new Set<string>();
  const active = currentSigningKey();
  if (active?.trim()) keys.add(active);
  try {
    const previous: unknown = JSON.parse(
      process.env.CLICKWRAP_PREVIOUS_KEYS || "[]",
    );
    if (Array.isArray(previous)) {
      for (const key of previous) {
        if (typeof key === "string" && key.trim()) keys.add(key);
      }
    }
  } catch {
    // Malformed rotation settings must never enable an unverified download.
  }
  return Array.from(keys);
}

export function certificateMac(
  receipt: Receipt & { clickwrapCertificate: Uint8Array },
  key: string,
) {
  const { id, agreementId, linkId, clickwrapRevision, clickwrapCertificate } =
    receipt;
  return createHmac("sha256", key)
    .update(
      JSON.stringify([
        "clickwrap-pdf-v2",
        id,
        agreementId,
        linkId,
        clickwrapRevision,
      ]),
    )
    .update(clickwrapCertificate)
    .digest();
}

function matches(signature: unknown, digest: Buffer) {
  return (
    typeof signature === "string" &&
    /^[0-9a-f]{64}$/.test(signature) &&
    timingSafeEqual(Buffer.from(signature, "hex"), digest)
  );
}

// Older PDFs only authenticated the embedded acceptance.json. New receipts
// also authenticate the exact PDF bytes and cannot fall back to version 1.
export async function verifyStoredCertificate(
  receipt: Receipt & Pick<AgreementResponse, "clickwrapCertificateMac">,
) {
  const { clickwrapCertificate: bytes, clickwrapCertificateMac: mac } = receipt;
  const keys = verificationKeys();
  if (!bytes?.length || !keys.length) return false;
  if (mac !== null) {
    return keys.some((key) =>
      matches(
        mac,
        certificateMac({ ...receipt, clickwrapCertificate: bytes }, key),
      ),
    );
  }

  try {
    const pdf = await PDFDocument.load(bytes);
    const files = pdf.catalog
      .lookup(PDFName.of("Names"), PDFDict)
      .lookup(PDFName.of("EmbeddedFiles"), PDFDict)
      .lookup(PDFName.of("Names"), PDFArray);
    const stream = files
      .lookup(1, PDFDict)
      .lookup(PDFName.of("EF"), PDFDict)
      .lookup(PDFName.of("F"));
    if (!(stream instanceof PDFRawStream)) return false;
    const { evidence, signature } = JSON.parse(
      Buffer.from(decodePDFRawStream(stream).decode()).toString("utf8"),
    );
    return (
      evidence.version === 1 &&
      evidence.certificateId === receipt.id &&
      evidence.agreementId === receipt.agreementId &&
      evidence.linkId === receipt.linkId &&
      evidence.revision === receipt.clickwrapRevision &&
      keys.some((key) =>
        matches(
          signature,
          createHmac("sha256", key)
            .update(JSON.stringify(evidence), "utf8")
            .digest(),
        ),
      )
    );
  } catch {
    return false;
  }
}
