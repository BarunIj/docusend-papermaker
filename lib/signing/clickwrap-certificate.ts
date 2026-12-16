import type { Prisma } from "@prisma/client";
import { createHmac, randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { PDFDocument, StandardFonts } from "pdf-lib";

import { type ClickwrapTerms, getClickwrapRevision } from "./clickwrap";
import { certificateMac, currentSigningKey } from "./clickwrap-integrity";

export async function createClickwrapResponse({
  terms,
  linkId,
  name,
  email,
  emailVerified,
  ip,
  acceptedAt = new Date(),
  secret = currentSigningKey(),
}: {
  terms: ClickwrapTerms;
  linkId: string;
  name: string;
  email: string;
  emailVerified: boolean;
  ip?: string;
  acceptedAt?: Date;
  secret?: string;
}): Promise<Prisma.AgreementResponseUncheckedCreateWithoutViewInput> {
  if (!secret?.trim())
    throw new Error("The NDA certificate signing key is not configured.");

  const id = randomUUID();
  const revision = getClickwrapRevision(terms);
  const evidence = {
    version: 2,
    certificateId: id,
    agreementId: terms.id,
    linkId,
    agreementTitle: terms.name,
    agreementText: terms.content,
    revision,
    signerName: name,
    signerEmail: email,
    emailVerified,
    acceptedAt: acceptedAt.toISOString(),
    ipAddress: ip && isIP(ip.trim()) ? ip.trim() : null,
    assent: "I agree to these NDA terms and sign with my name and email.",
  };
  const signature = createHmac("sha256", secret)
    .update(JSON.stringify(evidence), "utf8")
    .digest("hex");

  const pdf = await PDFDocument.create();
  pdf.setTitle("NDA clickwrap certificate");
  pdf.setCreationDate(acceptedAt);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const supported = new Set(font.getCharacterSet());
  const size = 11;
  let page = pdf.addPage([612, 792]);
  let y = 742;
  const addLine = (line: string) => {
    if (y < 50) {
      page = pdf.addPage([612, 792]);
      y = 742;
    }
    page.drawText(line, { x: 48, y, size, font });
    y -= 16;
  };
  const addText = (text: string) => {
    for (const paragraph of text.split(/\r?\n/)) {
      // Escape unsupported glyphs so the visible certificate preserves their
      // values. The attached evidence preserves the exact UTF-8 terms.
      const printable = Array.from(paragraph, (char) => {
        const code = char.codePointAt(0)!;
        if (char === "\t") return "    ";
        return supported.has(code) ? char : `\\u{${code.toString(16)}}`;
      }).join("");
      let line = "";
      for (const char of printable) {
        if (font.widthOfTextAtSize(line + char, size) > 516) {
          addLine(line);
          line = "";
        }
        line += char;
      }
      addLine(line);
    }
  };

  addText(
    [
      "NDA CLICKWRAP CERTIFICATE",
      "",
      `Agreement: ${evidence.agreementTitle}`,
      `Signer: ${evidence.signerName}`,
      `Email: ${evidence.signerEmail} (${emailVerified ? "verified" : "entered by signer"})`,
      `Accepted at (UTC): ${evidence.acceptedAt}`,
      `IP address: ${evidence.ipAddress ?? "unavailable"}`,
      `Certificate ID: ${id}`,
      `Link ID: ${linkId}`,
      `Terms SHA-256: ${revision}`,
      `Audit record HMAC-SHA256: ${signature}`,
      "",
      evidence.assent,
      "",
      "ACCEPTED TERMS",
      "",
      evidence.agreementText,
    ].join("\n"),
  );

  await pdf.attach(
    Buffer.from(JSON.stringify({ evidence, signature }), "utf8"),
    "acceptance.json",
    {
      mimeType: "application/json",
      description: "Signed acceptance record and exact terms",
    },
  );

  const certificate = await pdf.save();
  return {
    id,
    agreementId: terms.id,
    linkId,
    signerName: name,
    signerEmail: email,
    signingStatus: "COMPLETED",
    signedAt: acceptedAt,
    completedAt: acceptedAt,
    signedFileName: `nda-certificate-${id}.pdf`,
    clickwrapRevision: revision,
    clickwrapCertificate: certificate,
    clickwrapCertificateMac: certificateMac(
      {
        id,
        agreementId: terms.id,
        linkId,
        clickwrapRevision: revision,
        clickwrapCertificate: certificate,
      },
      secret,
    ).toString("hex"),
  };
}
