export type RemoteUnshareStatus =
  "ACTIVE" | "REVOKED" | "ALLOWLISTED" | "DEGRADED";

export interface FenceEvaluationResult {
  allowed: boolean;
  reason: "ALLOWED" | "REVOKED" | "ALLOWLIST_OVERRIDE" | "BLOCKED_ASN";
}

export interface RemoteUnshareFenceRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  linkId: string;
  blockedAsnsJson: unknown;
  allowlistCidrsJson: unknown;
  revokeLatencyMs: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface RemoteUnshareCloudEvent<T = Record<string, unknown>> {
  specversion: "1.0";
  id: string;
  source: string;
  type: "com.signet.r35.remote_unshare_kill_switch_ip_asn_fence.v1";
  time: string;
  datacontenttype: "application/json";
  subject: string;
  data: T;
}

export class RemoteUnshareFenceError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(message);
    this.name = "RemoteUnshareFenceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}
