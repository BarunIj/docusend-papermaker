import { z } from "zod";

import { DEAL_VELOCITY_STATUSES } from "./types";

export const dealVelocityStatusSchema = z.enum(DEAL_VELOCITY_STATUSES);

export const dealVelocitySignalsSchema = z.object({
  stakeholderCount: z.number().int().min(1).max(100),
  executiveSponsorEngaged: z.boolean(),
  legalReviewStarted: z.boolean(),
  documentViewsCount: z.number().int().min(0).max(10_000),
  avgResponseHours: z.number().finite().min(0).max(2_000),
  redlineRounds: z.number().int().min(0).max(100),
  historicalSampleSize: z.number().int().min(0).max(100_000),
  historicalWinRate: z.number().finite().min(0).max(1).optional(),
  historicalMedianDaysToClose: z.number().finite().min(1).max(365).optional(),
});

export const createDealVelocityPredictionSchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  idempotencyKey: z.string().trim().min(1).max(128),
  dealId: z.string().trim().min(1).max(128),
  signals: dealVelocitySignalsSchema,
  notes: z.string().trim().max(1_000).optional(),
});

export const updateDealVelocityPredictionSchema = z
  .object({
    teamId: z.string().trim().min(1).max(128),
    id: z.string().trim().min(1).max(128),
    expectedVersion: z.number().int().min(1),
    status: dealVelocityStatusSchema.optional(),
    signals: dealVelocitySignalsSchema.optional(),
    notes: z.string().trim().max(1_000).optional(),
  })
  .refine(
    (data) =>
      data.status !== undefined ||
      data.signals !== undefined ||
      data.notes !== undefined,
    {
      message: "At least one of status, signals, or notes must be provided.",
    },
  );

export const deleteDealVelocityPredictionSchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  id: z.string().trim().min(1).max(128),
});

export const listDealVelocityPredictionsQuerySchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  dealId: z.string().trim().min(1).max(128).optional(),
  status: dealVelocityStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export type CreateDealVelocityPredictionDto = z.infer<
  typeof createDealVelocityPredictionSchema
>;
export type UpdateDealVelocityPredictionDto = z.infer<
  typeof updateDealVelocityPredictionSchema
>;
export type DeleteDealVelocityPredictionDto = z.infer<
  typeof deleteDealVelocityPredictionSchema
>;
