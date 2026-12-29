import type {
  CloudEventEnvelope,
  SseProgressFrame,
} from "@/lib/api/v2/docusend-env";

export const WHITE_LABEL_DOMAIN_CLOUD_EVENT_TYPE =
  "com.signet.r35.custom_white_label_deal_room_domains.v1" as const;

export const WHITE_LABEL_DOMAIN_CLOUD_EVENT_SOURCE =
  "/api/v2/docusend_papermaker/white-label-domains" as const;

export const ISOLATE_MEMORY_MB_MIN = 32;
export const ISOLATE_MEMORY_MB_MAX = 512;
export const ISOLATE_MEMORY_MB_DEFAULT = 128;

export const ISOLATE_CPU_MS_MIN = 10;
export const ISOLATE_CPU_MS_MAX = 250;
export const ISOLATE_CPU_MS_DEFAULT = 50;

export const TEAM_ISOLATE_MEMORY_MB_QUOTA = 2048;
export const TEAM_ISOLATE_CPU_MS_QUOTA = 1000;
export const TEAM_MAX_DOMAINS_QUOTA = 25;

export type WhiteLabelDomainStatus =
  | "PENDING_DNS"
  | "DNS_VERIFIED"
  | "TLS_PROVISIONING"
  | "ACTIVE"
  | "SUSPENDED"
  | "REVOKED";

export type WhiteLabelTlsStatus =
  "PENDING" | "ISSUING" | "ACTIVE" | "EXPIRING" | "FAILED" | "REVOKED";

export type WhiteLabelDomainAction =
  "UPDATE_CONFIG" | "VERIFY_DNS" | "PROVISION_TLS" | "SUSPEND" | "ACTIVATE";

export interface WhiteLabelDomainCertRecord {
  id: string;
  domainId: string;
  teamId: string;
  fingerprintSha256: string;
  issuer: string;
  expiresAt: Date;
  createdAt: Date;
}

export interface WhiteLabelDomainRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  hostname: string;
  verificationToken: string;
  dnsVerified: boolean;
  tlsStatus: WhiteLabelTlsStatus;
  isolateMemoryMb: number;
  isolateCpuMs: number;
  status: WhiteLabelDomainStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
  certificates: WhiteLabelDomainCertRecord[];
}

export interface CreateDomainPersistenceInput {
  teamId: string;
  idempotencyKey: string;
  hostname: string;
  verificationToken: string;
  dnsVerified: boolean;
  tlsStatus: WhiteLabelTlsStatus;
  isolateMemoryMb: number;
  isolateCpuMs: number;
  status: WhiteLabelDomainStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateDomainPersistenceInput {
  dnsVerified?: boolean;
  tlsStatus?: WhiteLabelTlsStatus;
  isolateMemoryMb?: number;
  isolateCpuMs?: number;
  status?: WhiteLabelDomainStatus;
  auditChecksum: string;
  payloadJson?: Record<string, unknown>;
}

export interface CreateCertPersistenceInput {
  domainId: string;
  teamId: string;
  fingerprintSha256: string;
  issuer: string;
  expiresAt: Date;
}

export interface TeamIsolateQuotas {
  maxDomains: number;
  maxTotalMemoryMb: number;
  maxTotalCpuMs: number;
}

export interface WhiteLabelDomainMutationResult {
  domain: WhiteLabelDomainRecord;
  idempotentReplay: boolean;
  event: CloudEventEnvelope<Record<string, unknown>>;
  sseFrames: SseProgressFrame[];
}

export interface WhiteLabelDomainDeleteResult {
  deleted: true;
  id: string;
  teamId: string;
  event: CloudEventEnvelope<Record<string, unknown>>;
  sseFrames: SseProgressFrame[];
}

export class WhiteLabelDomainError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "WhiteLabelDomainError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.details = details;
  }
}
