import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";

import type { NarrationChapter, PitchNarrationDeckStatus } from "./types";

export const PITCH_NARRATION_SIGNING_SECRET_ENV_VARS = [
  "PITCH_NARRATION_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "SIGNING_SECRET",
] as const;

export interface DeckAuditChecksumPayload {
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  mediaStreamUrl: string;
  chapters: NarrationChapter[];
  watermarkedStream: boolean;
  status: PitchNarrationDeckStatus;
  version: number;
  payload: Record<string, unknown>;
}

function stableSortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stableSortValue(item));
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const entry = record[key];
      if (entry !== undefined) {
        sorted[key] = stableSortValue(entry);
      }
    }
    return sorted;
  }
  return value;
}

export function canonicalizeJson(value: unknown): string {
  return JSON.stringify(stableSortValue(value));
}

export function resolvePitchNarrationSigningSecret(): string {
  return resolveSigningSecret([...PITCH_NARRATION_SIGNING_SECRET_ENV_VARS]);
}

export function computeDeckAuditChecksum(
  data: DeckAuditChecksumPayload,
  secret?: string,
): string {
  const signingSecret = secret ?? resolvePitchNarrationSigningSecret();
  const canonicalPayload = canonicalizeJson(data);
  return computeHmacSha256Hex(canonicalPayload, signingSecret);
}

export function verifyDeckAuditChecksum(
  data: DeckAuditChecksumPayload,
  expectedChecksum: string,
  secret?: string,
): boolean {
  const signingSecret = secret ?? resolvePitchNarrationSigningSecret();
  const canonicalPayload = canonicalizeJson(data);
  return verifyHmacSha256Hex(canonicalPayload, expectedChecksum, signingSecret);
}
