export const CRM_PROVIDERS = ["HUBSPOT", "PIPEDRIVE"] as const;
export type CrmProvider = (typeof CRM_PROVIDERS)[number];

export const CRM_CONNECTION_STATUSES = ["ACTIVE", "REVOKED"] as const;
export type CrmConnectionStatus = (typeof CRM_CONNECTION_STATUSES)[number];

export const CRM_EVENT_TYPES = [
  "document.viewed",
  "lead.hot",
  "nda.signed",
  "payment.completed",
] as const;
export type CrmEventType = (typeof CRM_EVENT_TYPES)[number];

export const CRM_DELIVERY_STATUSES = ["DELIVERED", "FAILED"] as const;
export type CrmDeliveryStatus = (typeof CRM_DELIVERY_STATUSES)[number];

export type CrmFieldMapping = Record<string, string>;

export interface CrmConnectionRecord {
  id: string;
  teamId: string;
  provider: CrmProvider;
  encryptedAccessToken: string;
  encryptedRefreshToken: string | null;
  scopes: string;
  status: CrmConnectionStatus;
  fieldMappingJson: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface CrmConnectionPublic {
  id: string;
  teamId: string;
  provider: CrmProvider;
  scopes: string[];
  status: CrmConnectionStatus;
  fieldMapping: CrmFieldMapping;
  version: number;
  hasRefreshToken: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ConnectProviderInput {
  provider: CrmProvider;
  accessToken: string;
  refreshToken?: string | null;
  scopes: string[];
  fieldMapping?: CrmFieldMapping;
}

export interface CrmWebhookEndpointRecord {
  id: string;
  teamId: string;
  targetUrl: string;
  signingSecretEnc: string;
  eventsJson: string;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface CrmWebhookEndpointPublic {
  id: string;
  teamId: string;
  targetUrl: string;
  events: CrmEventType[];
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RegisterWebhookEndpointInput {
  targetUrl: string;
  signingSecret: string;
  events: CrmEventType[];
  active?: boolean;
}

export interface CrmDeliveryAttemptRecord {
  id: string;
  teamId: string;
  endpointId: string;
  eventType: CrmEventType;
  idempotencyKey: string;
  payloadHash: string;
  status: CrmDeliveryStatus;
  httpStatus: number | null;
  attemptCount: number;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CrmSyncEventInput {
  eventId: string;
  eventType: CrmEventType;
  occurredAt?: string;
  documentId?: string;
  documentTitle?: string;
  contactEmail?: string;
  contactName?: string;
  companyName?: string;
  dealValueCents?: number;
  currency?: string;
  metadata?: Record<string, unknown>;
}

export interface StandardizedCrmPayload {
  schemaVersion: "1.0";
  eventId: string;
  eventType: CrmEventType;
  teamId: string;
  occurredAt: string;
  data: {
    documentId: string | null;
    documentTitle: string | null;
    contactEmail: string | null;
    contactName: string | null;
    companyName: string | null;
    dealValueCents: number | null;
    currency: string | null;
    metadata: Record<string, unknown>;
  };
  providers: {
    hubspot: {
      objectType: "deal" | "contact" | "engagement";
      properties: Record<string, unknown>;
    };
    pipedrive: {
      entity: "deal" | "person" | "activity";
      fields: Record<string, unknown>;
    };
    automation: {
      zapierEvent: CrmEventType;
      makeEvent: CrmEventType;
      flatFields: Record<string, unknown>;
    };
  };
}

export interface WebhookDispatchOutcome {
  endpointId: string;
  targetUrl: string;
  idempotencyKey: string;
  status: CrmDeliveryStatus;
  httpStatus: number | null;
  deduplicated: boolean;
  lastError: string | null;
}

export interface DispatchEventResult {
  eventId: string;
  eventType: CrmEventType;
  teamId: string;
  payloadHash: string;
  outcomes: WebhookDispatchOutcome[];
}

export interface WebhookHttpRequest {
  url: string;
  method: "POST";
  headers: Record<string, string>;
  body: string;
}

export interface WebhookHttpResponse {
  ok: boolean;
  status: number;
  bodyText?: string;
}

export type WebhookHttpTransport = (
  req: WebhookHttpRequest,
) => Promise<WebhookHttpResponse>;

export class CrmSyncError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;

  constructor(httpStatus: number, code: string, message: string) {
    super(message);
    this.name = "CrmSyncError";
    this.httpStatus = httpStatus;
    this.code = code;
  }
}

export function isCrmProvider(value: unknown): value is CrmProvider {
  return (
    typeof value === "string" &&
    (CRM_PROVIDERS as readonly string[]).includes(value)
  );
}

export function isCrmEventType(value: unknown): value is CrmEventType {
  return (
    typeof value === "string" &&
    (CRM_EVENT_TYPES as readonly string[]).includes(value)
  );
}
