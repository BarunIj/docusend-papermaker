import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  decodePDFRawStream,
} from "pdf-lib";

import { getClickwrapRevision, validateClickwrapAcceptance } from "./clickwrap";
import { createClickwrapResponse } from "./clickwrap-certificate";

const terms = {
  id: "agreement-one",
  name: "Client NDA",
  content: "Keep these files confidential.\nExact terms: 合意 • naïve",
};
const input = {
  terms,
  agreed: true,
  name: " Alex Client ",
  email: "Alex@example.com",
};
const acceptedAt = new Date("2026-12-11T10:00:00.000Z");

test("requires identity, explicit assent, and the exact current NDA", () => {
  assert.deepEqual(validateClickwrapAcceptance(terms, input), {
    email: "alex@example.com",
    name: "Alex Client",
  });
  for (const invalid of [
    { ...input, agreed: false },
    { ...input, agreed: "true" },
    { ...input, name: "" },
    { ...input, email: "missing-address" },
    { ...input, terms: { ...terms, id: "another-link-nda" } },
    { ...input, terms: { ...terms, content: "Old language" } },
    { ...input, terms: { ...terms, name: "Old title" } },
  ]) {
    assert.ok("error" in validateClickwrapAcceptance(terms, invalid));
  }
  assert.notEqual(
    getClickwrapRevision(terms),
    getClickwrapRevision({ ...terms, content: "Revised terms" }),
  );
});

test("stores an audit PDF with exact UTF-8 terms, identity, timestamp, and IP", async () => {
  const key = "local-test-signing-key";
  const response = await createClickwrapResponse({
    terms,
    linkId: "link-one",
    name: "Alex Client",
    email: "alex@example.com",
    emailVerified: true,
    ip: "2001:db8::10",
    acceptedAt,
    secret: key,
  });

  assert.equal(response.signingStatus, "COMPLETED");
  assert.equal(response.clickwrapRevision, getClickwrapRevision(terms));
  assert.equal(Object.hasOwn(response, "viewId"), false);
  const certificate = response.clickwrapCertificate;
  assert.ok(certificate);
  const pdf = await PDFDocument.load(certificate);
  assert.equal(pdf.getTitle(), "NDA clickwrap certificate");
  assert.ok(pdf.getPageCount() >= 1);
  const files = pdf.catalog
    .lookup(PDFName.of("Names"), PDFDict)
    .lookup(PDFName.of("EmbeddedFiles"), PDFDict)
    .lookup(PDFName.of("Names"), PDFArray);
  const stream = files
    .lookup(1, PDFDict)
    .lookup(PDFName.of("EF"), PDFDict)
    .lookup(PDFName.of("F"));
  assert.ok(stream instanceof PDFRawStream);
  const { evidence, signature } = JSON.parse(
    Buffer.from(decodePDFRawStream(stream).decode()).toString("utf8"),
  );
  assert.equal(evidence.agreementText, terms.content);
  assert.equal(evidence.agreementId, terms.id);
  assert.equal(evidence.linkId, "link-one");
  assert.equal(evidence.certificateId, response.id);
  assert.equal(evidence.signerName, "Alex Client");
  assert.equal(evidence.signerEmail, "alex@example.com");
  assert.equal(evidence.emailVerified, true);
  assert.equal(evidence.ipAddress, "2001:db8::10");
  assert.equal(evidence.acceptedAt, acceptedAt.toISOString());
  assert.equal(
    signature,
    createHmac("sha256", key).update(JSON.stringify(evidence)).digest("hex"),
  );
});

test("fails instead of issuing an unsigned certificate when the key is empty", async () => {
  await assert.rejects(
    createClickwrapResponse({
      terms,
      linkId: "link-one",
      name: "Alex Client",
      email: "alex@example.com",
      emailVerified: false,
      secret: "",
    }),
    /signing key is not configured/,
  );
});
