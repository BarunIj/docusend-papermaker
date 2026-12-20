import {
  GENESIS_CHAIN_HASH,
  canonicalJson,
  computeChainEntryHash,
  sha256Hex,
  signReceipt,
  verifyReceiptSignature,
} from "./crypto.ts";
import { type NdaClickwrapRepository } from "./repository.ts";
import {
  NdaClickwrapError,
  type AuditChainVerificationResult,
  type CreateNdaPolicyInput,
  type CreateNdaPolicyResult,
  type EvaluateGateInput,
  type GateEvaluationResult,
  type NdaAcceptanceReceiptRecord,
  type NdaClickwrapPolicyRecord,
  type NdaRuleDag,
  type RecordAcceptanceInput,
  type RevokePolicyResult,
  type UpdateNdaPolicyInput,
} from "./types.ts";

export interface NdaClickwrapServiceOptions {
  hmacSecret?: string;
}

const DEFAULT_FALLBACK_SECRET = "docusend-r33-nda-clickwrap-hmac-default-key";

export function validateRuleDag(dag: NdaRuleDag): string[] {
  if (!dag || !Array.isArray(dag.nodes) || dag.nodes.length === 0) {
    throw new NdaClickwrapError(
      "Rule DAG must contain at least one rule node",
      400,
      "INVALID_INPUT",
    );
  }

  const nodeIds = new Set<string>();
  for (const node of dag.nodes) {
    if (!node || typeof node.id !== "string" || node.id.trim().length === 0) {
      throw new NdaClickwrapError(
        "Every NDA rule node must have a non-empty string id",
        400,
        "INVALID_INPUT",
      );
    }
    if (
      typeof node.condition !== "string" ||
      node.condition.trim().length === 0
    ) {
      throw new NdaClickwrapError(
        `Rule node '${node.id}' must define a non-empty condition`,
        400,
        "INVALID_INPUT",
      );
    }
    if (!Array.isArray(node.dependsOn)) {
      throw new NdaClickwrapError(
        `Rule node '${node.id}' must define dependsOn as an array`,
        400,
        "INVALID_INPUT",
      );
    }
    if (nodeIds.has(node.id)) {
      throw new NdaClickwrapError(
        `Duplicate rule node id '${node.id}' in NDA rule DAG`,
        400,
        "INVALID_INPUT",
      );
    }
    nodeIds.add(node.id);
  }

  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();

  for (const id of nodeIds) {
    inDegree.set(id, 0);
    adjacency.set(id, []);
  }

  for (const node of dag.nodes) {
    const seenDeps = new Set<string>();
    for (const depId of node.dependsOn) {
      if (depId === node.id) {
        throw new NdaClickwrapError(
          `Self-referencing cycle detected on rule node '${node.id}'`,
          400,
          "CYCLIC_RULE_DAG",
        );
      }
      if (!nodeIds.has(depId)) {
        throw new NdaClickwrapError(
          `Rule node '${node.id}' depends on unknown node '${depId}'`,
          400,
          "INVALID_INPUT",
        );
      }
      if (seenDeps.has(depId)) {
        continue;
      }
      seenDeps.add(depId);
      adjacency.get(depId)!.push(node.id);
      inDegree.set(node.id, (inDegree.get(node.id) ?? 0) + 1);
    }
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) {
      queue.push(id);
    }
  }

  const topologicalOrder: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift()!;
    topologicalOrder.push(current);
    const neighbors = adjacency.get(current) ?? [];
    for (const next of neighbors) {
      const nextDeg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) {
        queue.push(next);
      }
    }
  }

  if (topologicalOrder.length !== dag.nodes.length) {
    throw new NdaClickwrapError(
      "Cyclic dependency detected in NDA clickwrap rule DAG",
      400,
      "CYCLIC_RULE_DAG",
    );
  }

  return topologicalOrder;
}

function normalizeSignerEmailHash(input: {
  signerEmail?: string;
  signerEmailHash?: string;
}): string {
  if (input.signerEmailHash && input.signerEmailHash.trim().length > 0) {
    return input.signerEmailHash.trim().toLowerCase();
  }
  if (input.signerEmail && input.signerEmail.trim().length > 0) {
    return sha256Hex(input.signerEmail.trim().toLowerCase());
  }
  throw new NdaClickwrapError(
    "Either signerEmail or signerEmailHash is required",
    400,
    "INVALID_INPUT",
  );
}

export class NdaClickwrapService {
  private readonly repo: NdaClickwrapRepository;
  private readonly hmacSecret: string;
  private readonly degradedTenants: Set<string>;

  constructor(
    repo: NdaClickwrapRepository,
    options?: NdaClickwrapServiceOptions,
  ) {
    this.repo = repo;
    this.hmacSecret =
      options?.hmacSecret ??
      process.env.NDA_CLICKWRAP_HMAC_SECRET ??
      DEFAULT_FALLBACK_SECRET;
    this.degradedTenants = new Set<string>();
  }

  markTenantDegraded(teamId: string): void {
    if (teamId.trim().length > 0) {
      this.degradedTenants.add(teamId);
    }
  }

  clearTenantDegraded(teamId: string): void {
    this.degradedTenants.delete(teamId);
  }

  isTenantDegraded(teamId: string): boolean {
    return this.degradedTenants.has(teamId);
  }

  private assertTenantOperational(teamId: string): void {
    if (!teamId || teamId.trim().length === 0) {
      throw new NdaClickwrapError("teamId is required", 400, "INVALID_INPUT");
    }
    if (this.degradedTenants.has(teamId)) {
      throw new NdaClickwrapError(
        `Tenant '${teamId}' is currently in degraded fail-closed mode`,
        503,
        "TENANT_DEGRADED",
      );
    }
  }

  private computePolicyChecksum(fields: {
    teamId: string;
    documentId: string;
    ndaTitle: string;
    ndaBodySha256: string;
    ruleDagJson: NdaRuleDag;
    requireFullScroll: boolean;
    status: string;
  }): string {
    return sha256Hex(canonicalJson(fields));
  }

  async createPolicy(
    input: CreateNdaPolicyInput,
  ): Promise<CreateNdaPolicyResult> {
    this.assertTenantOperational(input.teamId);

    if (!input.idempotencyKey || input.idempotencyKey.trim().length === 0) {
      throw new NdaClickwrapError(
        "idempotencyKey is required",
        400,
        "INVALID_INPUT",
      );
    }
    if (!input.documentId || input.documentId.trim().length === 0) {
      throw new NdaClickwrapError(
        "documentId is required",
        400,
        "INVALID_INPUT",
      );
    }
    if (!input.ndaTitle || input.ndaTitle.trim().length === 0) {
      throw new NdaClickwrapError("ndaTitle is required", 400, "INVALID_INPUT");
    }
    if (!input.createdByUserId || input.createdByUserId.trim().length === 0) {
      throw new NdaClickwrapError(
        "createdByUserId is required",
        400,
        "INVALID_INPUT",
      );
    }

    const topologicalOrder = validateRuleDag(input.ruleDag);

    const existing = await this.repo.findPolicyByIdempotencyKey(
      input.teamId,
      input.idempotencyKey,
    );
    if (existing) {
      return {
        policy: existing,
        idempotentHit: true,
        topologicalOrder,
      };
    }

    const ndaBodySha256 =
      input.ndaBodySha256 && input.ndaBodySha256.trim().length > 0
        ? input.ndaBodySha256.trim().toLowerCase()
        : input.ndaBody && input.ndaBody.length > 0
          ? sha256Hex(input.ndaBody)
          : "";

    if (!ndaBodySha256) {
      throw new NdaClickwrapError(
        "Either ndaBody or ndaBodySha256 is required",
        400,
        "INVALID_INPUT",
      );
    }

    const requireFullScroll = input.requireFullScroll ?? true;
    const auditChecksum = this.computePolicyChecksum({
      teamId: input.teamId,
      documentId: input.documentId,
      ndaTitle: input.ndaTitle.trim(),
      ndaBodySha256,
      ruleDagJson: input.ruleDag,
      requireFullScroll,
      status: "ACTIVE",
    });

    const policy = await this.repo.createPolicy({
      teamId: input.teamId,
      idempotencyKey: input.idempotencyKey.trim(),
      documentId: input.documentId.trim(),
      ndaTitle: input.ndaTitle.trim(),
      ndaBodySha256,
      ruleDagJson: input.ruleDag,
      requireFullScroll,
      status: "ACTIVE",
      version: 1,
      auditChecksum,
      payloadJson: input.payloadJson ?? {},
      createdByUserId: input.createdByUserId.trim(),
    });

    return {
      policy,
      idempotentHit: false,
      topologicalOrder,
    };
  }

  async getPolicy(
    teamId: string,
    policyId: string,
  ): Promise<NdaClickwrapPolicyRecord> {
    if (!teamId || !policyId) {
      throw new NdaClickwrapError(
        "teamId and policyId are required",
        400,
        "INVALID_INPUT",
      );
    }
    const policy = await this.repo.findPolicyById(teamId, policyId);
    if (!policy) {
      throw new NdaClickwrapError(
        `NDA policy '${policyId}' not found for team '${teamId}'`,
        404,
        "NOT_FOUND",
      );
    }
    return policy;
  }

  async listPolicies(
    teamId: string,
    documentId?: string,
  ): Promise<NdaClickwrapPolicyRecord[]> {
    if (!teamId || teamId.trim().length === 0) {
      throw new NdaClickwrapError("teamId is required", 400, "INVALID_INPUT");
    }
    return this.repo.listPoliciesByTeam(teamId, documentId);
  }

  async updatePolicy(
    input: UpdateNdaPolicyInput,
  ): Promise<NdaClickwrapPolicyRecord> {
    this.assertTenantOperational(input.teamId);

    if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
      throw new NdaClickwrapError(
        "expectedVersion must be a positive integer",
        400,
        "INVALID_INPUT",
      );
    }

    if (input.ruleDag) {
      validateRuleDag(input.ruleDag);
    }

    const existing = await this.repo.findPolicyById(
      input.teamId,
      input.policyId,
    );
    if (!existing) {
      throw new NdaClickwrapError(
        `NDA policy '${input.policyId}' not found for team '${input.teamId}'`,
        404,
        "NOT_FOUND",
      );
    }

    if (existing.version !== input.expectedVersion) {
      throw new NdaClickwrapError(
        `Version conflict: expected ${input.expectedVersion}, actual ${existing.version}`,
        409,
        "VERSION_CONFLICT",
      );
    }

    const nextNdaBodySha256 =
      input.ndaBodySha256 && input.ndaBodySha256.trim().length > 0
        ? input.ndaBodySha256.trim().toLowerCase()
        : input.ndaBody && input.ndaBody.length > 0
          ? sha256Hex(input.ndaBody)
          : existing.ndaBodySha256;

    const nextTitle = input.ndaTitle?.trim() ?? existing.ndaTitle;
    const nextDag = input.ruleDag ?? existing.ruleDagJson;
    const nextRequireFullScroll =
      input.requireFullScroll ?? existing.requireFullScroll;
    const nextStatus = input.status ?? existing.status;

    const nextAuditChecksum = this.computePolicyChecksum({
      teamId: existing.teamId,
      documentId: existing.documentId,
      ndaTitle: nextTitle,
      ndaBodySha256: nextNdaBodySha256,
      ruleDagJson: nextDag,
      requireFullScroll: nextRequireFullScroll,
      status: nextStatus,
    });

    const updated = await this.repo.updatePolicyOptimistic(
      input.teamId,
      input.policyId,
      input.expectedVersion,
      {
        ndaTitle: nextTitle,
        ndaBodySha256: nextNdaBodySha256,
        ruleDagJson: nextDag,
        requireFullScroll: nextRequireFullScroll,
        status: nextStatus,
        auditChecksum: nextAuditChecksum,
        payloadJson: input.payloadJson ?? existing.payloadJson,
      },
    );

    if (!updated) {
      throw new NdaClickwrapError(
        `Optimistic lock failed for NDA policy '${input.policyId}'`,
        409,
        "VERSION_CONFLICT",
      );
    }

    return updated;
  }

  async revokePolicy(
    teamId: string,
    policyId: string,
    expectedVersion?: number,
  ): Promise<RevokePolicyResult> {
    this.assertTenantOperational(teamId);

    const existing = await this.repo.findPolicyById(teamId, policyId);
    if (!existing) {
      throw new NdaClickwrapError(
        `NDA policy '${policyId}' not found for team '${teamId}'`,
        404,
        "NOT_FOUND",
      );
    }

    const versionToMatch = expectedVersion ?? existing.version;
    if (existing.version !== versionToMatch) {
      throw new NdaClickwrapError(
        `Version conflict: expected ${versionToMatch}, actual ${existing.version}`,
        409,
        "VERSION_CONFLICT",
      );
    }

    const nextAuditChecksum = this.computePolicyChecksum({
      teamId: existing.teamId,
      documentId: existing.documentId,
      ndaTitle: existing.ndaTitle,
      ndaBodySha256: existing.ndaBodySha256,
      ruleDagJson: existing.ruleDagJson,
      requireFullScroll: existing.requireFullScroll,
      status: "REVOKED",
    });

    const updated = await this.repo.updatePolicyOptimistic(
      teamId,
      policyId,
      versionToMatch,
      {
        status: "REVOKED",
        auditChecksum: nextAuditChecksum,
      },
    );

    if (!updated) {
      throw new NdaClickwrapError(
        `Optimistic lock failed while revoking NDA policy '${policyId}'`,
        409,
        "VERSION_CONFLICT",
      );
    }

    const preservedReceiptCount = await this.repo.countReceiptsForPolicy(
      teamId,
      policyId,
    );

    return {
      policy: updated,
      preservedReceiptCount,
    };
  }

  async recordAcceptance(
    input: RecordAcceptanceInput,
  ): Promise<NdaAcceptanceReceiptRecord> {
    this.assertTenantOperational(input.teamId);

    const policy = await this.repo.findPolicyById(input.teamId, input.policyId);
    if (!policy) {
      throw new NdaClickwrapError(
        `NDA policy '${input.policyId}' not found for team '${input.teamId}'`,
        404,
        "NOT_FOUND",
      );
    }

    if (policy.status !== "ACTIVE") {
      throw new NdaClickwrapError(
        `Cannot record acceptance for NDA policy in status '${policy.status}'`,
        409,
        "POLICY_NOT_ACTIVE",
      );
    }

    if (policy.requireFullScroll && !input.scrolledToBottom) {
      throw new NdaClickwrapError(
        "Full NDA scroll is required before recording acceptance",
        400,
        "INVALID_INPUT",
      );
    }

    const signerEmailHash = normalizeSignerEmailHash(input);
    const existingReceipts = await this.repo.listReceiptsForPolicy(
      input.teamId,
      input.policyId,
    );
    const previousChainHash =
      existingReceipts.length > 0
        ? existingReceipts[existingReceipts.length - 1]!.entryChainHash
        : GENESIS_CHAIN_HASH;

    const sequence = existingReceipts.length + 1;
    const entryChainHash = computeChainEntryHash(previousChainHash, {
      teamId: input.teamId,
      policyId: input.policyId,
      signerEmailHash,
      ndaBodySha256: policy.ndaBodySha256,
      sequence,
    });

    const hmacSignature = signReceipt(entryChainHash, this.hmacSecret);

    return this.repo.appendReceipt({
      teamId: input.teamId,
      policyId: input.policyId,
      signerEmailHash,
      ndaBodySha256: policy.ndaBodySha256,
      previousChainHash,
      entryChainHash,
      hmacSignature,
    });
  }

  async verifyAuditChain(
    teamId: string,
    policyId: string,
  ): Promise<AuditChainVerificationResult> {
    if (!teamId || !policyId) {
      throw new NdaClickwrapError(
        "teamId and policyId are required",
        400,
        "INVALID_INPUT",
      );
    }

    const receipts = await this.repo.listReceiptsForPolicy(teamId, policyId);
    let expectedPreviousHash = GENESIS_CHAIN_HASH;

    for (let i = 0; i < receipts.length; i += 1) {
      const receipt = receipts[i]!;
      if (receipt.previousChainHash !== expectedPreviousHash) {
        return {
          valid: false,
          totalReceipts: receipts.length,
          brokenAtIndex: i,
          brokenReceiptId: receipt.id,
          reason: "PREVIOUS_HASH_MISMATCH",
        };
      }

      const recomputedEntryHash = computeChainEntryHash(
        receipt.previousChainHash,
        {
          teamId: receipt.teamId,
          policyId: receipt.policyId,
          signerEmailHash: receipt.signerEmailHash,
          ndaBodySha256: receipt.ndaBodySha256,
          sequence: i + 1,
        },
      );

      if (receipt.entryChainHash !== recomputedEntryHash) {
        return {
          valid: false,
          totalReceipts: receipts.length,
          brokenAtIndex: i,
          brokenReceiptId: receipt.id,
          reason: "ENTRY_HASH_MISMATCH",
        };
      }

      if (
        !verifyReceiptSignature(
          receipt.entryChainHash,
          receipt.hmacSignature,
          this.hmacSecret,
        )
      ) {
        return {
          valid: false,
          totalReceipts: receipts.length,
          brokenAtIndex: i,
          brokenReceiptId: receipt.id,
          reason: "INVALID_HMAC_SIGNATURE",
        };
      }

      expectedPreviousHash = receipt.entryChainHash;
    }

    return {
      valid: true,
      totalReceipts: receipts.length,
      headChainHash: expectedPreviousHash,
    };
  }

  async countReceipts(teamId: string, policyId: string): Promise<number> {
    return this.repo.countReceiptsForPolicy(teamId, policyId);
  }

  async evaluateGateAccess(
    input: EvaluateGateInput,
  ): Promise<GateEvaluationResult> {
    if (this.degradedTenants.has(input.teamId)) {
      return {
        allowed: false,
        reason: "TENANT_DEGRADED",
        chainValid: false,
      };
    }

    const policy = await this.repo.findPolicyById(input.teamId, input.policyId);
    if (!policy) {
      return {
        allowed: false,
        reason: "POLICY_NOT_FOUND",
        chainValid: false,
      };
    }

    if (policy.status !== "ACTIVE") {
      return {
        allowed: false,
        reason: "POLICY_NOT_ACTIVE",
        chainValid: false,
      };
    }

    const chainCheck = await this.verifyAuditChain(
      input.teamId,
      input.policyId,
    );
    if (!chainCheck.valid) {
      return {
        allowed: false,
        reason: "AUDIT_CHAIN_TAMPERED",
        chainValid: false,
      };
    }

    const signerEmailHash = normalizeSignerEmailHash(input);
    const receipts = await this.repo.listReceiptsForPolicy(
      input.teamId,
      input.policyId,
    );

    const matchingReceipt = receipts.find(
      (r) =>
        r.teamId === input.teamId &&
        r.policyId === input.policyId &&
        r.signerEmailHash === signerEmailHash &&
        r.ndaBodySha256 === policy.ndaBodySha256,
    );

    if (!matchingReceipt) {
      return {
        allowed: false,
        reason: "ACCEPTANCE_REQUIRED",
        chainValid: true,
      };
    }

    return {
      allowed: true,
      reason: "VERIFIED_ACCEPTANCE",
      chainValid: true,
      receiptId: matchingReceipt.id,
      acceptedAt: matchingReceipt.acceptedAt,
    };
  }
}
