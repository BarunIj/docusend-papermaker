export type NdaPolicyStatus = "ACTIVE" | "PAUSED" | "REVOKED";

export type NdaRuleAction =
  | "REQUIRE_SCROLL"
  | "REQUIRE_SIGNATURE"
  | "ALLOW"
  | "DENY";

export interface NdaRuleNode {
  id: string;
  condition: string;
  dependsOn: string[];
  action?: NdaRuleAction;
}

export interface NdaRuleDag {
  nodes: NdaRuleNode[];
}

export interface NdaClickwrapPolicyRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  ndaTitle: string;
  ndaBodySha256: string;
  ruleDagJson: NdaRuleDag;
  requireFullScroll: boolean;
  status: NdaPolicyStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface NdaAcceptanceReceiptRecord {
  id: string;
  teamId: string;
  policyId: string;
  signerEmailHash: string;
  ndaBodySha256: string;
  previousChainHash: string;
  entryChainHash: string;
  hmacSignature: string;
  acceptedAt: Date;
}

export interface CreateNdaPolicyInput {
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  ndaTitle: string;
  ndaBody?: string;
  ndaBodySha256?: string;
  ruleDag: NdaRuleDag;
  requireFullScroll?: boolean;
  payloadJson?: Record<string, unknown>;
  createdByUserId: string;
}

export interface CreateNdaPolicyResult {
  policy: NdaClickwrapPolicyRecord;
  idempotentHit: boolean;
  topologicalOrder: string[];
}

export interface UpdateNdaPolicyInput {
  teamId: string;
  policyId: string;
  expectedVersion: number;
  ndaTitle?: string;
  ndaBody?: string;
  ndaBodySha256?: string;
  ruleDag?: NdaRuleDag;
  requireFullScroll?: boolean;
  status?: NdaPolicyStatus;
  payloadJson?: Record<string, unknown>;
}

export interface RecordAcceptanceInput {
  teamId: string;
  policyId: string;
  signerEmail?: string;
  signerEmailHash?: string;
  scrolledToBottom: boolean;
}

export interface EvaluateGateInput {
  teamId: string;
  policyId: string;
  signerEmail?: string;
  signerEmailHash?: string;
}

export type GateDenialReason =
  | "VERIFIED_ACCEPTANCE"
  | "TENANT_DEGRADED"
  | "POLICY_NOT_FOUND"
  | "POLICY_NOT_ACTIVE"
  | "AUDIT_CHAIN_TAMPERED"
  | "ACCEPTANCE_REQUIRED";

export interface GateEvaluationResult {
  allowed: boolean;
  reason: GateDenialReason;
  chainValid: boolean;
  receiptId?: string;
  acceptedAt?: Date;
}

export interface AuditChainVerificationResult {
  valid: boolean;
  totalReceipts: number;
  headChainHash?: string;
  brokenAtIndex?: number;
  brokenReceiptId?: string;
  reason?: string;
}

export interface RevokePolicyResult {
  policy: NdaClickwrapPolicyRecord;
  preservedReceiptCount: number;
}

export type NdaClickwrapErrorCode =
  | "CYCLIC_RULE_DAG"
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "VERSION_CONFLICT"
  | "TENANT_DEGRADED"
  | "POLICY_NOT_ACTIVE"
  | "CHAIN_TAMPERED"
  | "UNAUTHORIZED"
  | "FORBIDDEN";

export class NdaClickwrapError extends Error {
  public readonly httpStatus: number;
  public readonly code: NdaClickwrapErrorCode;

  constructor(
    message: string,
    httpStatus: number,
    code: NdaClickwrapErrorCode,
  ) {
    super(message);
    this.name = "NdaClickwrapError";
    this.httpStatus = httpStatus;
    this.code = code;
  }
}
