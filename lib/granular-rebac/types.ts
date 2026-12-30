import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export const GRANULAR_REBAC_EVENT_TYPE =
  "com.signet.r35.granular_folder_file_rebac_r22.v1" as const;

export const GRANULAR_REBAC_EVENT_SOURCE =
  "/api/v2/docusend_papermaker/granular-rebac" as const;

export const REBAC_RESOURCE_TYPES = ["FOLDER", "FILE"] as const;
export type RebacResourceType = (typeof REBAC_RESOURCE_TYPES)[number];

export const REBAC_RELATIONS = [
  "OWNER",
  "EDITOR",
  "COMMENTER",
  "VIEWER",
  "AUDITOR",
  "RESTRICTED",
] as const;
export type RebacRelation = (typeof REBAC_RELATIONS)[number];

export const REBAC_POLICY_STATUSES = ["ACTIVE", "REVOKED", "ARCHIVED"] as const;
export type RebacPolicyStatus = (typeof REBAC_POLICY_STATUSES)[number];

/**
 * R22 granular folder/file permission bitmask flags.
 */
export const REBAC_PERMISSION_BITS = {
  VIEW: 1 << 0,
  DOWNLOAD: 1 << 1,
  COMMENT: 1 << 2,
  EDIT: 1 << 3,
  SHARE: 1 << 4,
  MANAGE_POLICY: 1 << 5,
  DELETE: 1 << 6,
  AUDIT: 1 << 7,
} as const;

export type RebacPermissionName = keyof typeof REBAC_PERMISSION_BITS;

export const REBAC_PERMISSION_ALL_MASK =
  REBAC_PERMISSION_BITS.VIEW |
  REBAC_PERMISSION_BITS.DOWNLOAD |
  REBAC_PERMISSION_BITS.COMMENT |
  REBAC_PERMISSION_BITS.EDIT |
  REBAC_PERMISSION_BITS.SHARE |
  REBAC_PERMISSION_BITS.MANAGE_POLICY |
  REBAC_PERMISSION_BITS.DELETE |
  REBAC_PERMISSION_BITS.AUDIT;

export const RELATION_DEFAULT_PERMISSION_MASK: Record<RebacRelation, number> = {
  OWNER: REBAC_PERMISSION_ALL_MASK,
  EDITOR:
    REBAC_PERMISSION_BITS.VIEW |
    REBAC_PERMISSION_BITS.DOWNLOAD |
    REBAC_PERMISSION_BITS.COMMENT |
    REBAC_PERMISSION_BITS.EDIT |
    REBAC_PERMISSION_BITS.SHARE,
  COMMENTER:
    REBAC_PERMISSION_BITS.VIEW |
    REBAC_PERMISSION_BITS.DOWNLOAD |
    REBAC_PERMISSION_BITS.COMMENT,
  VIEWER: REBAC_PERMISSION_BITS.VIEW | REBAC_PERMISSION_BITS.DOWNLOAD,
  AUDITOR: REBAC_PERMISSION_BITS.VIEW | REBAC_PERMISSION_BITS.AUDIT,
  RESTRICTED: REBAC_PERMISSION_BITS.VIEW,
};

export interface GranularRebacPayload {
  parentFolderId?: string | null;
  inheritFromParent?: boolean;
  denyMask?: number;
  expiresAt?: string | null;
  conditions?: Record<string, unknown>;
  notes?: string;
  metadata?: Record<string, unknown>;
}

export interface GranularRebacPolicyRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  resourceType: RebacResourceType;
  resourceId: string;
  principalId: string;
  relation: RebacRelation;
  permissionMask: number;
  status: RebacPolicyStatus;
  version: number;
  auditChecksum: string;
  payloadJson: GranularRebacPayload;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface RebacEvaluationResult {
  teamId: string;
  principalId: string;
  resourceType: RebacResourceType;
  resourceId: string;
  parentFolderId: string | null;
  effectiveMask: number;
  denyMask: number;
  requiredMask: number;
  allowed: boolean;
  grantedPermissions: RebacPermissionName[];
  deniedPermissions: RebacPermissionName[];
  directPolicyIds: string[];
  inheritedFromPolicyIds: string[];
}

export interface GranularRebacCloudEventData {
  action: "CREATED" | "UPDATED" | "DELETED" | "EVALUATED" | "REPLAYED";
  teamId: string;
  policyId: string;
  resourceType: RebacResourceType;
  resourceId: string;
  principalId: string;
  relation: RebacRelation;
  permissionMask: number;
  status: RebacPolicyStatus;
  version: number;
  auditChecksum: string;
  actorUserId: string;
  idempotentReplay?: boolean;
}

export type GranularRebacCloudEvent =
  CloudEventEnvelope<GranularRebacCloudEventData>;

export interface GranularRebacMutationResult {
  policy: GranularRebacPolicyRecord;
  idempotentReplay: boolean;
  signatureVerified: boolean;
  cloudEvent: GranularRebacCloudEvent;
}

export interface GranularRebacDeleteResult {
  deleted: true;
  policy: GranularRebacPolicyRecord;
  cloudEvent: GranularRebacCloudEvent;
}

export class GranularRebacError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;
  public readonly retryAfterSec?: number;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    options?: {
      details?: Record<string, unknown>;
      retryAfterSec?: number;
    },
  ) {
    super(message);
    this.name = "GranularRebacError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.details = options?.details;
    this.retryAfterSec = options?.retryAfterSec;
  }
}
