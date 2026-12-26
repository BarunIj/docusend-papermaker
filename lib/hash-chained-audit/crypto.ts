import { createHash } from "node:crypto";

import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";

import {
  GENESIS_PREVIOUS_HASH,
  type HashChainEntryVerificationInput,
  type HashChainVerificationResult,
} from "./types";

export const HASH_CHAINED_AUDIT_SIGNING_ENV_VARS = [
  "HASH_CHAINED_AUDIT_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

export function resolveAuditSigningSecret(): string {
  return resolveSigningSecret(HASH_CHAINED_AUDIT_SIGNING_ENV_VARS);
}

export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(
    ([a], [b]) => a.localeCompare(b),
  );
  const serialized = entries.map(
    ([key, val]) => `${JSON.stringify(key)}:${canonicalizeJson(val)}`,
  );
  return `{${serialized.join(",")}}`;
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

export interface EntryHashInput {
  teamId: string;
  dataroomId: string;
  previousHash: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export function computeEntryHash(input: EntryHashInput): string {
  const canonicalPayload = canonicalizeJson({
    teamId: input.teamId,
    dataroomId: input.dataroomId,
    previousHash: input.previousHash,
    payloadJson: input.payloadJson,
    createdByUserId: input.createdByUserId,
  });
  return sha256Hex(canonicalPayload);
}

export function computeMerkleRoot(hashes: string[]): string {
  if (hashes.length === 0) {
    return sha256Hex("");
  }
  let level = hashes.map((h) => h.trim().toLowerCase());
  while (level.length > 1) {
    const nextLevel: string[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = level[i + 1] ?? left;
      nextLevel.push(sha256Hex(`${left}:${right}`));
    }
    level = nextLevel;
  }
  return level[0];
}

export function computeAuditChecksum(
  payload: string | Record<string, unknown>,
  secret?: string,
): string {
  const signingSecret = secret ?? resolveAuditSigningSecret();
  const normalized =
    typeof payload === "string" ? payload : canonicalizeJson(payload);
  return computeHmacSha256Hex(normalized, signingSecret);
}

export function verifyAuditChecksum(
  payload: string | Record<string, unknown>,
  expectedChecksumHex: string,
  secret?: string,
): boolean {
  const signingSecret = secret ?? resolveAuditSigningSecret();
  const normalized =
    typeof payload === "string" ? payload : canonicalizeJson(payload);
  return verifyHmacSha256Hex(normalized, expectedChecksumHex, signingSecret);
}

export function verifyHashChain(
  entries: HashChainEntryVerificationInput[],
): HashChainVerificationResult {
  const checkedCount = entries.length;
  if (checkedCount === 0) {
    return {
      valid: true,
      checkedCount: 0,
      verifiedCount: 0,
      verifiabilityPercent: 100,
      computedMerkleRoot: computeMerkleRoot([]),
      expectedGenesisHash: GENESIS_PREVIOUS_HASH,
      brokenAtIndex: null,
      brokenEntryId: null,
      reason: null,
    };
  }

  let expectedPreviousHash = GENESIS_PREVIOUS_HASH;
  let verifiedCount = 0;
  let brokenAtIndex: number | null = null;
  let brokenEntryId: string | null = null;
  let reason: string | null = null;
  const entryHashes: string[] = [];

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (entry.previousHash !== expectedPreviousHash) {
      if (brokenAtIndex === null) {
        brokenAtIndex = i;
        brokenEntryId = entry.id;
        reason = `PREVIOUS_HASH_MISMATCH at index ${i}`;
      }
      entryHashes.push(entry.entryHash);
      expectedPreviousHash = entry.entryHash;
      continue;
    }

    const recomputedHash = computeEntryHash({
      teamId: entry.teamId,
      dataroomId: entry.dataroomId,
      previousHash: entry.previousHash,
      payloadJson: entry.payloadJson,
      createdByUserId: entry.createdByUserId,
    });

    if (recomputedHash !== entry.entryHash) {
      if (brokenAtIndex === null) {
        brokenAtIndex = i;
        brokenEntryId = entry.id;
        reason = `ENTRY_HASH_TAMPERED at index ${i}`;
      }
      entryHashes.push(entry.entryHash);
      expectedPreviousHash = entry.entryHash;
      continue;
    }

    const runningMerkleRoot = computeMerkleRoot([
      ...entryHashes,
      recomputedHash,
    ]);
    if (entry.merkleRoot !== runningMerkleRoot) {
      if (brokenAtIndex === null) {
        brokenAtIndex = i;
        brokenEntryId = entry.id;
        reason = `MERKLE_ROOT_MISMATCH at index ${i}`;
      }
      entryHashes.push(recomputedHash);
      expectedPreviousHash = recomputedHash;
      continue;
    }

    verifiedCount += 1;
    entryHashes.push(recomputedHash);
    expectedPreviousHash = recomputedHash;
  }

  const computedMerkleRoot = computeMerkleRoot(entryHashes);
  const verifiabilityPercent = Number(
    ((verifiedCount / checkedCount) * 100).toFixed(2),
  );

  return {
    valid: brokenAtIndex === null && verifiedCount === checkedCount,
    checkedCount,
    verifiedCount,
    verifiabilityPercent,
    computedMerkleRoot,
    expectedGenesisHash: GENESIS_PREVIOUS_HASH,
    brokenAtIndex,
    brokenEntryId,
    reason,
  };
}
