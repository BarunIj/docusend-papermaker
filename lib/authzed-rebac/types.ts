import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export const AUTHZED_CLOUDEVENT_TYPE =
  "com.signet.r35.r22_authzed_rebac_tenant_isolation.v1" as const;

export const AUTHZED_CLOUDEVENT_SOURCE =
  "/api/v2/docusend_papermaker/authzed-rebac" as const;

export const AUTHZED_SIGNING_ENV_VARS = [
  "DOCUSEND_AUTHZED_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
] as const;

export type AuthzedIncidentStatus =
  "VERIFIED" | "ISOLATION_VIOLATION" | "MITIGATED" | "QUARANTINED" | "RESOLVED";

export type IsolationDecision = "ALLOW" | "DENY" | "QUARANTINE";

export type AuthzedJsonValue =
  | string
  | number
  | boolean
  | null
  | AuthzedJsonValue[]
  | { [key: string]: AuthzedJsonValue };

export interface AuthzedReliabilityIncidentRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  zedToken: string;
  objectType: string;
  objectId: string;
  subjectId: string;
  relation: string;
  isolationDecision: IsolationDecision;
  status: AuthzedIncidentStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface AuthzedOutboxEventRecord {
  id: string;
  incidentId: string;
  teamId: string;
  eventType: string;
  payloadJson: Record<string, unknown>;
  deliveredAt: Date | null;
  createdAt: Date;
}

export interface AuthzedReliabilityIncidentWithOutbox extends AuthzedReliabilityIncidentRecord {
  outboxEvents: AuthzedOutboxEventRecord[];
}

export interface AuthzedActorContext {
  userId: string;
  teamId: string;
  role?: string;
}

export interface CreateAuthzedIncidentInput {
  teamId: string;
  idempotencyKey: string;
  zedToken: string;
  minZedToken?: string;
  objectType: string;
  objectId: string;
  subjectId: string;
  relation: string;
  isolationDecision?: IsolationDecision;
  status?: AuthzedIncidentStatus;
  payloadJson?: Record<string, unknown>;
}

export interface UpdateAuthzedIncidentInput {
  id: string;
  teamId: string;
  expectedVersion: number;
  zedToken?: string;
  minZedToken?: string;
  isolationDecision?: IsolationDecision;
  status?: AuthzedIncidentStatus;
  payloadJson?: Record<string, unknown>;
}

export interface ListAuthzedIncidentsQuery {
  teamId: string;
  status?: AuthzedIncidentStatus;
  objectType?: string;
  subjectId?: string;
  limit: number;
  cursor?: string;
}

export interface DeleteAuthzedIncidentInput {
  id: string;
  teamId: string;
}

export interface ZedTokenConsistencyResult {
  valid: boolean;
  zedToken: string;
  parsedRevision: number;
  minRequiredRevision: number | null;
  reason?: string;
}

export interface AuthzedCloudEventData {
  incidentId: string;
  teamId: string;
  idempotencyKey: string;
  zedToken: string;
  objectType: string;
  objectId: string;
  subjectId: string;
  relation: string;
  isolationDecision: IsolationDecision;
  status: AuthzedIncidentStatus;
  version: number;
  auditChecksum: string;
  action: "CREATED" | "UPDATED" | "DELETED" | "REPLAYED";
}

export type AuthzedCloudEvent = CloudEventEnvelope<AuthzedCloudEventData>;

export interface CreateAuthzedIncidentResult {
  incident: AuthzedReliabilityIncidentWithOutbox;
  idempotentReplay: boolean;
  cloudEvent: AuthzedCloudEvent;
  consistency: ZedTokenConsistencyResult;
}

export interface UpdateAuthzedIncidentResult {
  incident: AuthzedReliabilityIncidentWithOutbox;
  cloudEvent: AuthzedCloudEvent;
  consistency?: ZedTokenConsistencyResult;
}

export interface DeleteAuthzedIncidentResult {
  id: string;
  teamId: string;
  deleted: boolean;
  deletedOutboxCount: number;
  cloudEvent: AuthzedCloudEvent;
}

export interface OutboxReplayResult {
  teamId: string;
  replayedCount: number;
  deliveredIds: string[];
  events: AuthzedCloudEvent[];
}

export class AuthzedRebacError extends Error {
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
    this.name = "AuthzedRebacError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.details = options?.details;
    this.retryAfterSec = options?.retryAfterSec;
  }
}
