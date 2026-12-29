import type { TeamMemberRole } from "@/lib/api/v2/docusend-auth";
import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export const FEATURE_ID = "R35-F18" as const;
export const FEATURE_SLUG = "e2ee-vault" as const;
export const ROADMAP_ALIAS_SLUG =
  "r08-zero-knowledge-e2ee-sensitive-vault-mode" as const;
export const EVENT_TYPE =
  "com.signet.r35.r08_zero_knowledge_e2ee_sensitive_vault_mode.v1" as const;
export const EVENT_SOURCE = "/api/v2/docusend_papermaker/e2ee-vault" as const;

export const E2EE_VAULT_STATUSES = [
  "SEALED",
  "ACTIVE",
  "REVOKED",
  "DEGRADED",
] as const;

export type E2eeVaultStatus = (typeof E2EE_VAULT_STATUSES)[number];

export const KEY_WRAP_ALGORITHMS = [
  "AES-256-GCM",
  "RSA-OAEP-256",
  "X25519-AES-256-GCM",
] as const;

export type KeyWrapAlgorithm = (typeof KEY_WRAP_ALGORITHMS)[number];

export const REBAC_DECISIONS = ["ALLOW", "DENY"] as const;
export type RebacDecision = (typeof REBAC_DECISIONS)[number];

export type VaultAction = "read" | "seal" | "update" | "revoke" | "delete";

export interface SealedEnvelope {
  algorithm: "AES-256-GCM";
  iv: string;
  authTag: string;
  ciphertext: string;
  aad?: string;
  ciphertextHash: string;
}

export interface SecurityAuditLedgerRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  vaultId: string;
  keyWrapAlgo: string;
  ciphertextHash: string;
  rebacDecision: string;
  actorPrincipal: string;
  status: E2eeVaultStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateVaultEntryInput {
  teamId: string;
  idempotencyKey: string;
  vaultId: string;
  keyWrapAlgo?: KeyWrapAlgorithm;
  ciphertextHash: string;
  actorPrincipal?: string;
  status?: E2eeVaultStatus;
  payloadJson?: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateVaultEntryInput {
  id: string;
  teamId: string;
  expectedVersion: number;
  status?: E2eeVaultStatus;
  keyWrapAlgo?: KeyWrapAlgorithm;
  ciphertextHash?: string;
  payloadJson?: Record<string, unknown>;
}

export interface ListVaultEntriesQuery {
  teamId: string;
  vaultId?: string;
  status?: E2eeVaultStatus;
  limit: number;
  offset: number;
}

export interface DeleteVaultEntryInput {
  id: string;
  teamId: string;
  expectedVersion?: number;
}

export interface RebacCheckInput {
  teamId: string;
  userId: string;
  role: TeamMemberRole;
  vaultId: string;
  action: VaultAction;
}

export interface RebacCheckResult {
  decision: RebacDecision;
  relation: string;
  principal: string;
  reason: string;
}

export interface VaultEventData {
  featureId: typeof FEATURE_ID;
  operation: "created" | "updated" | "deleted";
  id: string;
  teamId: string;
  vaultId: string;
  status: E2eeVaultStatus;
  version: number;
  keyWrapAlgo: string;
  ciphertextHash: string;
  rebacDecision: string;
  actorPrincipal: string;
  auditChecksum: string;
}

export interface VaultMutationResult {
  record: SecurityAuditLedgerRecord;
  idempotentReplay: boolean;
  event: CloudEventEnvelope<VaultEventData>;
}

export interface VaultDeleteResult {
  deleted: true;
  id: string;
  teamId: string;
  vaultId: string;
  event: CloudEventEnvelope<VaultEventData>;
}

export interface VaultListResult {
  items: SecurityAuditLedgerRecord[];
  total: number;
  limit: number;
  offset: number;
}
