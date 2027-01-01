import { z } from "zod";

import {
  CLOUDEVENTS_OUTBOX_EVENT_TYPE,
  OUTBOX_ACTIONS,
  OUTBOX_STATUSES,
} from "./types";

export const outboxStatusSchema = z.enum(OUTBOX_STATUSES);

export const outboxActionSchema = z.enum(OUTBOX_ACTIONS);

export const listOutboxQuerySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  status: outboxStatusSchema.optional(),
  eventType: z.string().trim().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).default(0),
});

export const enqueueOutboxBodySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  idempotencyKey: z
    .string()
    .trim()
    .min(1, "idempotencyKey is required")
    .max(128),
  eventType: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .default(CLOUDEVENTS_OUTBOX_EVENT_TYPE),
  source: z.string().trim().min(1, "source is required").max(255),
  subject: z.string().trim().min(1, "subject is required").max(255),
  maxAttempts: z.number().int().min(1).max(20).default(3),
  payload: z.record(z.string(), z.unknown()),
});

export const transitionOutboxBodySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  id: z.string().trim().min(1, "id is required").max(128),
  expectedVersion: z.number().int().min(1),
  action: outboxActionSchema,
  failureReason: z.string().trim().min(1).max(500).optional(),
  baseBackoffMs: z.number().int().min(100).max(60_000).optional(),
  maxBackoffMs: z.number().int().min(100).max(300_000).optional(),
});

export const deleteOutboxQuerySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  id: z.string().trim().min(1, "id is required").max(128),
  expectedVersion: z.coerce.number().int().min(1).optional(),
});

export type ListOutboxQueryInput = z.infer<typeof listOutboxQuerySchema>;
export type EnqueueOutboxBodyInput = z.infer<typeof enqueueOutboxBodySchema>;
export type TransitionOutboxBodyInput = z.infer<
  typeof transitionOutboxBodySchema
>;
export type DeleteOutboxQueryInput = z.infer<typeof deleteOutboxQuerySchema>;
