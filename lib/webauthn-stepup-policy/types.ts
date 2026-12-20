export const FEATURE_ID = "R35-F57" as const;

export const EVENT_TYPE =
  "com.signet.r35.hardware_key_webauthn_domain_sso_step_up.v1" as const;

export const EVENT_SOURCE =
  "/api/v2/docusend_papermaker/webauthn-stepup-policy" as const;

export const MAX_VERIFY_LATENCY_SLA_MS = 2000 as const;

export const POLICY_STATUSES = [
  "ENFORCED",
  "OPTIONAL",
  "DISABLED",
  "DEGRADED",
] as const;

export type WebauthnStepupPolicyStatus = (typeof POLICY_STATUSES)[number];

export interface WebauthnStepupPolicyRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  folderId: string;
  requireFido2: boolean;
  ssoDomain: string;
  verifyLatencyMs: number;
  status: WebauthnStepupPolicyStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateWebauthnStepupPolicyInput {
  teamId: string;
  idempotencyKey: string;
  folderId: string;
  requireFido2?: boolean;
  ssoDomain: string;
  verifyLatencyMs?: number;
  status?: WebauthnStepupPolicyStatus;
  payloadJson?: Record<string, unknown>;
}

export interface UpdateWebauthnStepupPolicyInput {
  id: string;
  teamId: string;
  expectedVersion: number;
  folderId?: string;
  requireFido2?: boolean;
  ssoDomain?: string;
  verifyLatencyMs?: number;
  status?: WebauthnStepupPolicyStatus;
  payloadJson?: Record<string, unknown>;
}

export interface DeleteWebauthnStepupPolicyInput {
  id: string;
  teamId: string;
}

export interface StepupEvaluationInput {
  policy: Pick<
    WebauthnStepupPolicyRecord,
    "folderId" | "requireFido2" | "ssoDomain" | "verifyLatencyMs" | "status"
  >;
  userEmail: string;
  hasFido2Assertion: boolean;
  observedVerifyLatencyMs?: number;
}

export interface StepupEvaluationResult {
  allowed: boolean;
  folderId: string;
  domainMatched: boolean;
  fido2Satisfied: boolean;
  slaWithinBudget: boolean;
  effectiveLatencyMs: number;
  recommendedStatus: WebauthnStepupPolicyStatus;
  reasons: string[];
}

export interface ListPoliciesResult {
  items: WebauthnStepupPolicyRecord[];
  total: number;
}
