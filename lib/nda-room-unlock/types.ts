import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export type GateStatus = "PENDING_QUORUM" | "UNLOCKED" | "REVOKED";

export type ComplianceStandard =
  "ESIGN_EIDAS" | "ESIGN" | "EIDAS_AES" | "EIDAS_QES";

export type RedlineSeverity = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";

export type UsageEventType =
  | "GATE_CREATED"
  | "SIGNER_EXECUTED"
  | "ROOM_UNLOCKED"
  | "REDLINE_FLAGGED"
  | "GATE_UPDATED"
  | "GATE_REVOKED"
  | "GATE_DELETED";

export interface SignerEntry {
  signerId: string;
  email: string;
  fullName: string;
  signedAt: string;
  signatureDigest: string;
  certificateId: string;
  certificateSignature: string;
  ipHash?: string;
  userAgentHash?: string;
}

export interface RedlineFinding {
  id: string;
  ruleId: string;
  clause: string;
  severity: RedlineSeverity;
  summary: string;
  detectedAt: string;
}

export interface NdaRoomUnlockGateRecord {
  id: string;
  teamId: string;
  dataroomId: string;
  ndaTemplateHash: string;
  requiredQuorum: number;
  signedCount: number;
  status: GateStatus;
  complianceStandard: ComplianceStandard;
  signers: SignerEntry[];
  redlineFindings: RedlineFinding[];
  aclGrantTokenHash: string | null;
  unlockedAt: Date | null;
  idempotencyKey: string | null;
  version: number;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface NdaRoomUnlockUsageEventRecord {
  id: string;
  teamId: string;
  gateId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadata: Record<string, unknown>;
  createdAt: Date;
}

export interface CreateGateRepoInput {
  teamId: string;
  dataroomId: string;
  ndaTemplateHash: string;
  requiredQuorum: number;
  complianceStandard: ComplianceStandard;
  redlineFindings: RedlineFinding[];
  idempotencyKey: string | null;
}

export interface UpdateGateRepoInput {
  requiredQuorum?: number;
  signedCount?: number;
  status?: GateStatus;
  complianceStandard?: ComplianceStandard;
  signers?: SignerEntry[];
  redlineFindings?: RedlineFinding[];
  aclGrantTokenHash?: string | null;
  unlockedAt?: Date | null;
}

export interface CreateUsageEventRepoInput {
  teamId: string;
  gateId: string | null;
  actorId: string;
  eventType: UsageEventType | string;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadata: Record<string, unknown>;
}

export interface NdaRoomUnlockRepository {
  findGateById(
    teamId: string,
    id: string,
  ): Promise<NdaRoomUnlockGateRecord | null>;
  findGateByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<NdaRoomUnlockGateRecord | null>;
  listGates(
    teamId: string,
    filters?: { dataroomId?: string; status?: GateStatus },
  ): Promise<NdaRoomUnlockGateRecord[]>;
  createGate(input: CreateGateRepoInput): Promise<NdaRoomUnlockGateRecord>;
  updateGateWithOptimisticLock(
    teamId: string,
    id: string,
    expectedVersion: number,
    data: UpdateGateRepoInput,
  ): Promise<NdaRoomUnlockGateRecord | null>;
  deleteGateCascade(teamId: string, id: string): Promise<boolean>;
  recordUsageEvent(
    input: CreateUsageEventRepoInput,
  ): Promise<NdaRoomUnlockUsageEventRecord>;
  listUsageEvents(
    teamId: string,
    gateId?: string,
  ): Promise<NdaRoomUnlockUsageEventRecord[]>;
}

export interface CreateGateServiceInput {
  teamId: string;
  actorId: string;
  dataroomId: string;
  ndaTemplateHash: string;
  requiredQuorum: number;
  complianceStandard?: ComplianceStandard;
  redlineFindings?: Array<{
    ruleId: string;
    clause: string;
    severity: RedlineSeverity;
    summary: string;
  }>;
  idempotencyKey?: string;
}

export interface SignGateServiceInput {
  teamId: string;
  actorId: string;
  gateId: string;
  expectedVersion: number;
  signerEmail: string;
  signerFullName: string;
  clickwrapAccepted: boolean;
  ipAddress?: string;
  userAgent?: string;
  idempotencyKey?: string;
}

export interface UpdateGateServiceInput {
  teamId: string;
  actorId: string;
  gateId: string;
  expectedVersion: number;
  action: "update" | "add_redline" | "revoke";
  requiredQuorum?: number;
  complianceStandard?: ComplianceStandard;
  redlineFinding?: {
    ruleId: string;
    clause: string;
    severity: RedlineSeverity;
    summary: string;
  };
  reason?: string;
  idempotencyKey?: string;
}

export interface GateMutationResult {
  gate: NdaRoomUnlockGateRecord;
  deduplicated: boolean;
  degraded: boolean;
  cloudEvent?: CloudEventEnvelope<Record<string, unknown>>;
  issuedAclGrantToken?: string;
  usageEvent?: NdaRoomUnlockUsageEventRecord;
}

export interface ServiceHealthStatus {
  teamId: string;
  degraded: boolean;
  circuitOpen: boolean;
  gateCount: number;
}

export class NdaRoomUnlockError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;

  constructor(httpStatus: number, code: string, message: string) {
    super(message);
    this.name = "NdaRoomUnlockError";
    this.httpStatus = httpStatus;
    this.code = code;
  }
}
