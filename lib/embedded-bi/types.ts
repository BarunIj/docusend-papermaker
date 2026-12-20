import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export const EMBEDDED_BI_FEATURE_ID = "R35-F23" as const;

export const EMBEDDED_BI_EVENT_TYPE =
  "com.signet.r35.r37_embedded_analytics_executive_dashboards.v1" as const;

export const EMBEDDED_BI_EVENT_SOURCE =
  "/api/v2/docusend_papermaker/embedded-bi" as const;

export const EMBEDDED_BI_STATUSES = [
  "ACTIVE",
  "PAUSED",
  "REVOKED",
  "DEGRADED",
] as const;

export type ReportScheduleStatus = (typeof EMBEDDED_BI_STATUSES)[number];

export const MIN_JWT_TTL_SECONDS = 30;
export const MAX_JWT_TTL_SECONDS = 3600;
export const DEFAULT_JWT_TTL_SECONDS = 300;
export const DEFAULT_CRON_EXPRESSION = "0 9 * * 1";
export const DEFAULT_RENDER_P95_MS = 120;

export interface ReportScheduleRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  dashboardSlug: string;
  cronExpression: string;
  jwtTtlSeconds: number;
  embedTokenHash: string;
  renderP95Ms: number;
  status: ReportScheduleStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ReportScheduleDTO {
  id: string;
  teamId: string;
  idempotencyKey: string;
  dashboardSlug: string;
  cronExpression: string;
  jwtTtlSeconds: number;
  embedTokenHash: string;
  renderP95Ms: number;
  status: ReportScheduleStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface EmbedJwtHeader {
  alg: "HS256";
  typ: "JWT";
}

export interface EmbedJwtClaims {
  iss: "docusend-papermaker";
  aud: "embedded-bi";
  sub: string;
  tid: string;
  sid: string;
  slug: string;
  jti: string;
  iat: number;
  exp: number;
  fid: typeof EMBEDDED_BI_FEATURE_ID;
}

export interface MintedEmbedToken {
  token: string;
  tokenHash: string;
  claims: EmbedJwtClaims;
  expiresAt: string;
}

export type VerifyEmbedTokenFailureReason =
  | "MALFORMED_TOKEN"
  | "UNSUPPORTED_ALGORITHM"
  | "INVALID_SIGNATURE"
  | "TOKEN_EXPIRED"
  | "TEAM_MISMATCH"
  | "SLUG_MISMATCH"
  | "INVALID_CLAIMS"
  | "SCHEDULE_NOT_FOUND"
  | "SCHEDULE_INACTIVE"
  | "TOKEN_HASH_MISMATCH";

export type VerifyEmbedTokenResult =
  | {
      valid: true;
      claims: EmbedJwtClaims;
    }
  | {
      valid: false;
      reason: VerifyEmbedTokenFailureReason;
    };

export interface CreateReportScheduleInput {
  teamId: string;
  idempotencyKey: string;
  dashboardSlug: string;
  cronExpression?: string;
  jwtTtlSeconds?: number;
  renderP95Ms?: number;
  status?: ReportScheduleStatus;
  payloadJson?: Record<string, unknown>;
}

export interface UpdateReportScheduleInput {
  teamId: string;
  id: string;
  version: number;
  dashboardSlug?: string;
  cronExpression?: string;
  jwtTtlSeconds?: number;
  renderP95Ms?: number;
  status?: ReportScheduleStatus;
  payloadJson?: Record<string, unknown>;
  rotateEmbedToken?: boolean;
}

export interface DeleteReportScheduleInput {
  teamId: string;
  id: string;
  version?: number;
}

export interface ListReportSchedulesInput {
  teamId: string;
  status?: ReportScheduleStatus;
  dashboardSlug?: string;
  limit?: number;
}

export interface ReportScheduleActionResult<T> {
  featureId: typeof EMBEDDED_BI_FEATURE_ID;
  data: T;
  event: CloudEventEnvelope<Record<string, unknown>>;
  idempotentReplay?: boolean;
  embedToken?: string;
  embedTokenExpiresAt?: string;
  degraded?: boolean;
}

export class EmbeddedBiServiceError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly retryAfterSec?: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    options?: {
      retryAfterSec?: number;
      details?: Record<string, unknown>;
    },
  ) {
    super(message);
    this.name = "EmbeddedBiServiceError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = options?.retryAfterSec;
    this.details = options?.details;
  }
}

export function serializeReportSchedule(
  record: ReportScheduleRecord,
): ReportScheduleDTO {
  return {
    id: record.id,
    teamId: record.teamId,
    idempotencyKey: record.idempotencyKey,
    dashboardSlug: record.dashboardSlug,
    cronExpression: record.cronExpression,
    jwtTtlSeconds: record.jwtTtlSeconds,
    embedTokenHash: record.embedTokenHash,
    renderP95Ms: record.renderP95Ms,
    status: record.status,
    version: record.version,
    auditChecksum: record.auditChecksum,
    payloadJson: record.payloadJson,
    createdByUserId: record.createdByUserId,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}
