import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export const CLOUDEVENTS_OUTBOX_EVENT_TYPE =
  "com.signet.r35.r03_cloudevents_durable_workflow_bridge.v1" as const;

export const OUTBOX_STATUSES = [
  "PENDING",
  "PROCESSING",
  "DELIVERED",
  "RETRY_SCHEDULED",
  "DEAD_LETTER",
  "CANCELLED",
] as const;

export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

export const OUTBOX_ACTIONS = [
  "deliver",
  "retry",
  "dead_letter",
  "requeue",
  "cancel",
] as const;

export type OutboxTransitionAction = (typeof OUTBOX_ACTIONS)[number];

export interface CloudEventsOutboxRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  eventType: string;
  source: string;
  subject: string;
  attemptCount: number;
  maxAttempts: number;
  status: OutboxStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  deliveredAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CloudEventsOutboxDTO {
  id: string;
  teamId: string;
  idempotencyKey: string;
  eventType: string;
  source: string;
  subject: string;
  attemptCount: number;
  maxAttempts: number;
  status: OutboxStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  deliveredAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BackoffSchedule {
  attempt: number;
  delayMs: number;
  nextAttemptAt: string;
}

export interface EnqueueOutboxResult {
  record: CloudEventsOutboxDTO;
  replayed: boolean;
  cloudEvent: CloudEventEnvelope<Record<string, unknown>>;
}

export interface TransitionOutboxResult {
  record: CloudEventsOutboxDTO;
  previousStatus: OutboxStatus;
  action: OutboxTransitionAction;
  backoff?: BackoffSchedule;
  cloudEvent: CloudEventEnvelope<Record<string, unknown>>;
}

export interface ListOutboxResult {
  items: CloudEventsOutboxDTO[];
  total: number;
  limit: number;
  offset: number;
}

export interface DeleteOutboxResult {
  deleted: boolean;
  id: string;
  teamId: string;
}

export class CloudEventsOutboxError extends Error {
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
    this.name = "CloudEventsOutboxError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.details = details;
  }
}
