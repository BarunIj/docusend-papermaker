export type WorkflowBusTarget =
  "R03_N8N" | "R03_TEMPORAL" | "R03_ZAPIER" | "WEBHOOK";

export type SubscriptionStatus =
  | "ACTIVE"
  | "PAUSED"
  | "FILTERED_NOISE"
  | "RETRYING"
  | "DEAD_LETTERED"
  | "DELETED";

export interface DeadLetterEntry {
  id: string;
  signalId: string;
  reason: string;
  retryCount: number;
  failedAt: string;
  payloadHash: string;
}

export interface SignalFilterConfig {
  eventTypes?: string[];
  minScore?: number;
  dealIds?: string[];
  [key: string]: unknown;
}

export interface DealSignalSubscriptionRecord {
  id: string;
  teamId: string;
  targetUrl: string;
  workflowBusTarget: string;
  status: string;
  minDwellSeconds: number;
  maxRetries: number;
  retryCount: number;
  deadLetterCount: number;
  lastSignatureHex: string;
  deadLetterQueueJson: DeadLetterEntry[];
  signalFilterJson: SignalFilterConfig;
  idempotencyKey: string | null;
  version: number;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface DealSignalUsageEventRecord {
  id: string;
  teamId: string;
  subscriptionId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: Record<string, unknown>;
  createdAt: Date;
}

export interface DealSignalPayload {
  signalId: string;
  dealId?: string;
  eventType: string;
  dwellSeconds: number;
  score?: number;
  occurredAt?: string;
  metadata?: Record<string, unknown>;
}

export interface SignedWebhookEnvelope {
  id: string;
  timestamp: string;
  targetUrl: string;
  workflowBusTarget: string;
  payload: Record<string, unknown>;
  signatureHex: string;
  signatureHeader: string;
}

export interface CreateSubscriptionInput {
  teamId: string;
  actorId: string;
  targetUrl: string;
  workflowBusTarget?: WorkflowBusTarget;
  minDwellSeconds?: number;
  maxRetries?: number;
  signalFilterJson?: SignalFilterConfig;
  idempotencyKey?: string;
}

export interface UpdateSubscriptionInput {
  teamId: string;
  actorId: string;
  id: string;
  version: number;
  targetUrl?: string;
  workflowBusTarget?: WorkflowBusTarget;
  status?: Exclude<SubscriptionStatus, "DELETED">;
  minDwellSeconds?: number;
  maxRetries?: number;
  signalFilterJson?: SignalFilterConfig;
  idempotencyKey?: string;
}

export interface DispatchSignalInput {
  teamId: string;
  actorId: string;
  id: string;
  version: number;
  signal: DealSignalPayload;
  simulateFailure?: boolean;
  failureReason?: string;
  idempotencyKey?: string;
}

export interface DispatchSignalResult {
  subscription: DealSignalSubscriptionRecord;
  outcome:
    "DISPATCHED" | "FILTERED_NOISE" | "RETRY_SCHEDULED" | "DEAD_LETTERED";
  backoffMs: number | null;
  signedEnvelope: SignedWebhookEnvelope | null;
  usageEvent: DealSignalUsageEventRecord;
}

export interface DeleteSubscriptionInput {
  teamId: string;
  actorId: string;
  id: string;
  version?: number;
  idempotencyKey?: string;
}

export interface DealSignalBusServiceErrorShape {
  httpStatus: number;
  code: string;
  message: string;
}

export class DealSignalBusError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;

  constructor(httpStatus: number, code: string, message: string) {
    super(message);
    this.name = "DealSignalBusError";
    this.httpStatus = httpStatus;
    this.code = code;
  }
}
