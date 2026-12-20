import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";
import {
  VOICE_MULTIMODAL_FEATURE_ID,
  type AudioCodec,
  type AudioSessionStatus,
} from "./types";

export const VOICE_MULTIMODAL_SECRET_ENV_VARS = [
  "VOICE_MULTIMODAL_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
] as const;

export interface AuditChecksumPayload {
  teamId: string;
  idempotencyKey: string;
  locale: string;
  voiceProfile: string;
  codec: AudioCodec;
  ttfaMs: number;
  vadEnabled: boolean;
  status: AudioSessionStatus;
  version: number;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export function resolveVoiceMultimodalSigningSecret(): string {
  return resolveSigningSecret([...VOICE_MULTIMODAL_SECRET_ENV_VARS]);
}

function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortJsonValue);
  }
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    const keys = Object.keys(value as Record<string, unknown>).sort();
    for (const key of keys) {
      sorted[key] = sortJsonValue((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

export function canonicalizeAuditPayload(
  payload: AuditChecksumPayload,
): string {
  return JSON.stringify(
    sortJsonValue({
      featureId: VOICE_MULTIMODAL_FEATURE_ID,
      teamId: payload.teamId,
      idempotencyKey: payload.idempotencyKey,
      locale: payload.locale,
      voiceProfile: payload.voiceProfile,
      codec: payload.codec,
      ttfaMs: payload.ttfaMs,
      vadEnabled: payload.vadEnabled,
      status: payload.status,
      version: payload.version,
      payloadJson: payload.payloadJson,
      createdByUserId: payload.createdByUserId,
    }),
  );
}

export function computeSessionAuditChecksum(
  payload: AuditChecksumPayload,
  secret?: string,
): string {
  const resolvedSecret =
    secret && secret.trim().length >= 16
      ? secret.trim()
      : resolveVoiceMultimodalSigningSecret();
  const canonical = canonicalizeAuditPayload(payload);
  return computeHmacSha256Hex(canonical, resolvedSecret);
}

export function verifySessionAuditChecksum(
  payload: AuditChecksumPayload,
  expectedHex: string,
  secret?: string,
): boolean {
  const resolvedSecret =
    secret && secret.trim().length >= 16
      ? secret.trim()
      : resolveVoiceMultimodalSigningSecret();
  const canonical = canonicalizeAuditPayload(payload);
  return verifyHmacSha256Hex(canonical, expectedHex, resolvedSecret);
}
