import {
  computeHmacSha256Hex,
  EnvConfigError,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";
import {
  OCR_INGEST_FEATURE_ID,
  type OcrEngineTier,
  type OcrJobStatus,
} from "./types";

export const OCR_INGEST_SIGNING_SECRET_ENV_VARS = [
  "OCR_INGEST_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

export interface OcrAuditChecksumInput {
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  engineTier: OcrEngineTier;
  pageCount: number;
  confidenceScore: number;
  msPerPage: number;
  status: OcrJobStatus;
  version: number;
  createdByUserId: string;
}

export function getOcrIngestSigningSecret(secretOverride?: string): string {
  if (secretOverride !== undefined) {
    const trimmed = secretOverride.trim();
    if (trimmed.length < 16) {
      throw new EnvConfigError(
        "Provided OCR ingest signing secret must be at least 16 characters.",
      );
    }
    return trimmed;
  }
  return resolveSigningSecret(OCR_INGEST_SIGNING_SECRET_ENV_VARS);
}

export function serializeOcrAuditPayload(input: OcrAuditChecksumInput): string {
  return JSON.stringify({
    featureId: OCR_INGEST_FEATURE_ID,
    teamId: input.teamId,
    idempotencyKey: input.idempotencyKey,
    documentId: input.documentId,
    engineTier: input.engineTier,
    pageCount: input.pageCount,
    confidenceScore: Number(input.confidenceScore.toFixed(4)),
    msPerPage: input.msPerPage,
    status: input.status,
    version: input.version,
    createdByUserId: input.createdByUserId,
  });
}

export function computeOcrAuditChecksum(
  input: OcrAuditChecksumInput,
  secretOverride?: string,
): string {
  const secret = getOcrIngestSigningSecret(secretOverride);
  const canonicalPayload = serializeOcrAuditPayload(input);
  return computeHmacSha256Hex(canonicalPayload, secret);
}

export function verifyOcrAuditChecksum(
  input: OcrAuditChecksumInput,
  expectedChecksumHex: string,
  secretOverride?: string,
): boolean {
  const secret = getOcrIngestSigningSecret(secretOverride);
  const canonicalPayload = serializeOcrAuditPayload(input);
  return verifyHmacSha256Hex(canonicalPayload, expectedChecksumHex, secret);
}
