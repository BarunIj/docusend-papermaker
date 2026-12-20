import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";

import type { OnboardingProgressStatus } from "./types";

export const ONBOARDING_SIGNING_SECRET_ENV_VARS = [
  "ONBOARDING_TEMPLATES_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

export interface OnboardingChecksumInput {
  teamId: string;
  idempotencyKey: string;
  templateSlug: string;
  sourceSystem: string;
  currentStep: number;
  totalSteps: number;
  importedItems: number;
  status: OnboardingProgressStatus;
  version: number;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export function resolveOnboardingSigningSecret(
  overrideSecret?: string,
): string {
  const trimmed = overrideSecret?.trim();
  if (trimmed && trimmed.length >= 16) {
    return trimmed;
  }
  return resolveSigningSecret(ONBOARDING_SIGNING_SECRET_ENV_VARS);
}

export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const entries: string[] = [];
  for (const key of keys) {
    const val = record[key];
    if (val === undefined) continue;
    entries.push(`${JSON.stringify(key)}:${canonicalizeJson(val)}`);
  }
  return `{${entries.join(",")}}`;
}

export function buildOnboardingChecksumPayload(
  input: OnboardingChecksumInput,
): string {
  return canonicalizeJson({
    teamId: input.teamId,
    idempotencyKey: input.idempotencyKey,
    templateSlug: input.templateSlug,
    sourceSystem: input.sourceSystem,
    currentStep: input.currentStep,
    totalSteps: input.totalSteps,
    importedItems: input.importedItems,
    status: input.status,
    version: input.version,
    payloadJson: input.payloadJson,
    createdByUserId: input.createdByUserId,
  });
}

export function computeOnboardingAuditChecksum(
  input: OnboardingChecksumInput,
  overrideSecret?: string,
): string {
  const secret = resolveOnboardingSigningSecret(overrideSecret);
  const payload = buildOnboardingChecksumPayload(input);
  return computeHmacSha256Hex(payload, secret);
}

export function verifyOnboardingAuditChecksum(
  input: OnboardingChecksumInput,
  expectedHex: string,
  overrideSecret?: string,
): boolean {
  const secret = resolveOnboardingSigningSecret(overrideSecret);
  const payload = buildOnboardingChecksumPayload(input);
  return verifyHmacSha256Hex(payload, expectedHex, secret);
}
