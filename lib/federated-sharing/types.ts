export const FEATURE_ID = "R35-F37" as const;

export const EVENT_TYPE =
  "com.signet.r35.cross_org_federated_sharing_data_marketplace.v1" as const;

export const EVENT_SOURCE =
  "/api/v2/docusend_papermaker/federated-sharing" as const;

export const HANDSHAKE_SLA_MS = 50 as const;

export const FEDERATION_LINK_STATUSES = [
  "ACTIVE",
  "SUSPENDED",
  "REVOKED",
  "DEGRADED",
] as const;

export type FederationLinkStatus = (typeof FEDERATION_LINK_STATUSES)[number];

export const DEFAULT_LOCAL_CAPABILITIES = [
  "dataroom.share.read",
  "dataroom.share.write",
  "marketplace.catalog.read",
  "marketplace.dataset.subscribe",
  "audit.stream.v1",
] as const;

export interface FederationLinkRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  partnerOrgDomain: string;
  negotiatedCaps: string[];
  handshakeLatencyMs: number;
  status: FederationLinkStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface HandshakeEvaluation {
  localCaps: string[];
  partnerCaps: string[];
  negotiatedCaps: string[];
  handshakeLatencyMs: number;
  slaMet: boolean;
  status: Extract<FederationLinkStatus, "ACTIVE" | "DEGRADED">;
}

export interface CreateFederationLinkInput {
  teamId: string;
  idempotencyKey: string;
  partnerOrgDomain: string;
  partnerCaps: string[];
  localCaps?: string[];
  handshakeLatencyMs?: number;
  payloadJson?: Record<string, unknown>;
}

export interface UpdateFederationLinkInput {
  id: string;
  teamId: string;
  expectedVersion: number;
  status?: FederationLinkStatus;
  partnerCaps?: string[];
  localCaps?: string[];
  handshakeLatencyMs?: number;
  payloadJson?: Record<string, unknown>;
}

export interface ListFederationLinksFilter {
  teamId: string;
  status?: FederationLinkStatus;
  partnerOrgDomain?: string;
  limit?: number;
}

export interface DeleteFederationLinkInput {
  id: string;
  teamId: string;
}

export class FederatedSharingError extends Error {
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
    this.name = "FederatedSharingError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.details = options?.details;
    this.retryAfterSec = options?.retryAfterSec;
  }
}
