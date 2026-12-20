import { createHash } from "node:crypto";
import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";
import type { PdfExportStatus, PdfTemplateAst } from "./types";

export const PDF_EXPORT_SIGNING_SECRET_ENV_VARS = [
  "DOCUSEND_PDF_EXPORT_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

/**
 * Deterministic canonical JSON serializer.
 * Sorts all object keys lexicographically at every nesting depth and omits undefined
 * object properties so logically identical ASTs always serialize byte-for-byte identically.
 */
export function canonicalizeJsonValue(value: unknown): string {
  if (value === null || value === undefined) {
    return "null";
  }
  if (typeof value === "boolean" || typeof value === "number") {
    return Number.isFinite(value) || typeof value === "boolean"
      ? JSON.stringify(value)
      : "null";
  }
  if (typeof value === "string") {
    return JSON.stringify(value);
  }
  if (value instanceof Date) {
    return JSON.stringify(value.toISOString());
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJsonValue(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    const entries = keys.map(
      (key) => `${JSON.stringify(key)}:${canonicalizeJsonValue(record[key])}`,
    );
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(String(value));
}

/**
 * Serializes a PdfTemplateAst into a deterministic canonical UTF-8 representation.
 */
export function serializeTemplateAst(ast: PdfTemplateAst): string {
  return canonicalizeJsonValue(ast);
}

/**
 * Computes the deterministic SHA-256 hex digest of a canonicalized PdfTemplateAst.
 */
export function computeArtifactSha256(ast: PdfTemplateAst): string {
  const canonicalAst = serializeTemplateAst(ast);
  return createHash("sha256").update(canonicalAst, "utf8").digest("hex");
}

/**
 * Resolves the HMAC signing secret strictly from environment variables (no hardcoded fallback).
 */
export function resolvePdfExportSigningSecret(
  envVarNames: string[] = PDF_EXPORT_SIGNING_SECRET_ENV_VARS,
): string {
  return resolveSigningSecret(envVarNames);
}

export interface AuditChecksumInput {
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  templateKey: string;
  format: string;
  artifactSha256: string;
  status: PdfExportStatus | string;
  version: number;
}

export function buildAuditChecksumPayload(input: AuditChecksumInput): string {
  return canonicalizeJsonValue({
    artifactSha256: input.artifactSha256,
    documentId: input.documentId,
    format: input.format,
    idempotencyKey: input.idempotencyKey,
    status: input.status,
    teamId: input.teamId,
    templateKey: input.templateKey,
    version: input.version,
  });
}

export function computeAuditChecksum(
  input: AuditChecksumInput,
  signingSecret?: string,
): string {
  const secret = signingSecret ?? resolvePdfExportSigningSecret();
  const payload = buildAuditChecksumPayload(input);
  return computeHmacSha256Hex(payload, secret);
}

export function verifyAuditChecksum(
  input: AuditChecksumInput,
  expectedHex: string,
  signingSecret?: string,
): boolean {
  const secret = signingSecret ?? resolvePdfExportSigningSecret();
  const payload = buildAuditChecksumPayload(input);
  return verifyHmacSha256Hex(payload, expectedHex, secret);
}
