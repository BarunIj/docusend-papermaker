export type ScimSyncStatus = "SYNCED" | "PENDING" | "REVOKED" | "DEGRADED";

export type IdpProtocol = "SAML_2_0" | "OIDC" | "SCIM_2_0";

export type MappedTeamRole = "ADMIN" | "MANAGER" | "MEMBER";

export interface EnterpriseScimSyncRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  idpProtocol: string;
  externalGroupId: string;
  mappedRole: string;
  tupleCount: number;
  propagationMs: number;
  prevAuditHash: string;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface EnterpriseScimCloudEvent<T = Record<string, unknown>> {
  specversion: "1.0";
  id: string;
  source: string;
  type: "com.signet.r35.sso_saml_oidc_scim_immutable_audit_log.v1";
  time: string;
  datacontenttype: "application/json";
  subject: string;
  data: T;
}

export class EnterpriseScimError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(message);
    this.name = "EnterpriseScimError";
    this.code = code;
    this.statusCode = statusCode;
  }
}
