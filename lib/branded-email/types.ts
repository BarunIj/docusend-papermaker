import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export const R35_F26_FEATURE_ID = "R35-F26" as const;

export const BRANDED_EMAIL_EVENT_TYPE =
  "com.signet.r35.r25_branded_email_edge_inbound_reply_pipe.v1" as const;

export const BRANDED_EMAIL_EVENT_SOURCE =
  "/api/v2/docusend_papermaker/branded-email" as const;

export type BrandedEmailDirection = "OUTBOUND" | "INBOUND_REPLY";

export type BrandedEmailStatus =
  "QUEUED" | "DELIVERED" | "BOUNCED" | "DEGRADED";

export interface BrandedEmailDeliveryRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  senderDomain: string;
  recipientEmail: string;
  direction: BrandedEmailDirection;
  dkimSignature: string;
  enqueueMs: number;
  status: BrandedEmailStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateBrandedEmailInput {
  teamId: string;
  idempotencyKey: string;
  senderDomain: string;
  recipientEmail: string;
  direction?: BrandedEmailDirection;
  enqueueMs?: number;
  payloadJson?: Record<string, unknown>;
}

export interface UpdateBrandedEmailStatusInput {
  teamId: string;
  id: string;
  status: BrandedEmailStatus;
  expectedVersion: number;
  enqueueMs?: number;
  payloadJson?: Record<string, unknown>;
}

export interface DeleteBrandedEmailInput {
  teamId: string;
  id: string;
  expectedVersion?: number;
}

export interface ListBrandedEmailsQuery {
  teamId: string;
  direction?: BrandedEmailDirection;
  status?: BrandedEmailStatus;
  senderDomain?: string;
  limit?: number;
}

export interface BrandedEmailEventData {
  featureId: typeof R35_F26_FEATURE_ID;
  action: "DISPATCHED" | "DEDUPLICATED" | "STATUS_UPDATED" | "DELETED";
  teamId: string;
  deliveryId: string;
  idempotencyKey: string;
  senderDomain: string;
  recipientEmail: string;
  direction: BrandedEmailDirection;
  status: BrandedEmailStatus;
  version: number;
  auditChecksum: string;
  degraded: boolean;
}

export interface BrandedEmailDispatchResult {
  featureId: typeof R35_F26_FEATURE_ID;
  record: BrandedEmailDeliveryRecord;
  deduplicated: boolean;
  degraded: boolean;
  event: CloudEventEnvelope<BrandedEmailEventData>;
}

export interface BrandedEmailUpdateResult {
  featureId: typeof R35_F26_FEATURE_ID;
  record: BrandedEmailDeliveryRecord;
  event: CloudEventEnvelope<BrandedEmailEventData>;
}

export interface BrandedEmailDeleteResult {
  featureId: typeof R35_F26_FEATURE_ID;
  id: string;
  teamId: string;
  deleted: true;
  event: CloudEventEnvelope<BrandedEmailEventData>;
}

export interface BrandedEmailListResult {
  featureId: typeof R35_F26_FEATURE_ID;
  teamId: string;
  items: BrandedEmailDeliveryRecord[];
  total: number;
  degraded: boolean;
}

export interface BrandedEmailEdgeDispatchParams {
  teamId: string;
  idempotencyKey: string;
  senderDomain: string;
  recipientEmail: string;
  direction: BrandedEmailDirection;
  dkimSignature: string;
  mtaStsEnforced: boolean;
  enqueueMs: number;
  payloadJson: Record<string, unknown>;
}

export interface BrandedEmailEdgeDispatchResponse {
  accepted: boolean;
  enqueueMs: number;
  providerMessageId?: string;
  reason?: string;
}

export interface BrandedEmailEdgeTransport {
  dispatch(
    params: BrandedEmailEdgeDispatchParams,
  ): Promise<BrandedEmailEdgeDispatchResponse>;
}

export class BrandedEmailServiceError extends Error {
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
    this.name = "BrandedEmailServiceError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.details = details;
  }
}
