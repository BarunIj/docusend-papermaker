import { createHash, randomUUID, timingSafeEqual } from "node:crypto";

import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";

import type { CapTableScenarioOutput, GoldenCellParityResult } from "./types";

export const CAPTABLE_SIGNING_SECRET_ENV_VARS = [
  "CAPTABLE_SANDBOX_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

export function resolveCapTableSigningSecret(): string {
  return resolveSigningSecret(CAPTABLE_SIGNING_SECRET_ENV_VARS);
}

export function generateRecordId(): string {
  return randomUUID();
}

export function canonicalizeValue(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "number") {
    return Number.isFinite(value) ? Number(value.toFixed(6)).toString() : "0";
  }
  if (typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeValue(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const pairs = keys.map(
      (k) => `${JSON.stringify(k)}:${canonicalizeValue(record[k])}`,
    );
    return `{${pairs.join(",")}}`;
  }
  return JSON.stringify(String(value));
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

export function timingSafeEqualHex(aHex: string, bHex: string): boolean {
  const a = Buffer.from(aHex, "utf8");
  const b = Buffer.from(bHex, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Computes a deterministic SHA-256 checksum over the golden output cells
 * (valuation, ownership, option pool dilution, and 3-year ARR/gross-profit cells)
 * so any tampering or formula drift is immediately detected.
 */
export function computeGoldenCellParityHash(
  output: Pick<
    CapTableScenarioOutput,
    | "postMoneyValuationUsd"
    | "investorOwnershipPct"
    | "optionPoolPct"
    | "optionPoolDilutionPct"
    | "existingHoldersOwnershipPct"
    | "baseArrUsd"
    | "projections"
  >,
): string {
  const goldenPayload = canonicalizeValue({
    allowRawSheetExport: false,
    baseArrUsd: output.baseArrUsd,
    existingHoldersOwnershipPct: output.existingHoldersOwnershipPct,
    investorOwnershipPct: output.investorOwnershipPct,
    optionPoolDilutionPct: output.optionPoolDilutionPct,
    optionPoolPct: output.optionPoolPct,
    postMoneyValuationUsd: output.postMoneyValuationUsd,
    projections: output.projections.map((p) => ({
      arrUsd: p.arrUsd,
      grossProfitUsd: p.grossProfitUsd,
      year: p.year,
    })),
  });
  return sha256Hex(goldenPayload);
}

export function verifyGoldenCellParity(
  output: CapTableScenarioOutput,
  expectedHash: string,
): GoldenCellParityResult {
  const computedHash = computeGoldenCellParityHash(output);
  return {
    valid: timingSafeEqualHex(computedHash, expectedHash),
    expectedHash,
    computedHash,
  };
}

export function computeUsageEventHash(
  params: {
    teamId: string;
    modelId: string | null;
    actorId: string;
    eventType: string;
    units: number;
    idempotencyKey: string;
    metadataJson: Record<string, unknown>;
  },
  secret: string,
): string {
  const payload = canonicalizeValue(params);
  return computeHmacSha256Hex(payload, secret);
}

export function verifyUsageEventHash(
  params: {
    teamId: string;
    modelId: string | null;
    actorId: string;
    eventType: string;
    units: number;
    idempotencyKey: string;
    metadataJson: Record<string, unknown>;
  },
  expectedHash: string,
  secret: string,
): boolean {
  const payload = canonicalizeValue(params);
  return verifyHmacSha256Hex(payload, expectedHash, secret);
}
