import { z } from "zod";
import { AUDIO_CODECS, AUDIO_SESSION_STATUSES } from "./types";

export const audioCodecSchema = z.enum(AUDIO_CODECS);

export const audioSessionStatusSchema = z.enum(AUDIO_SESSION_STATUSES);

export const localeSchema = z
  .string()
  .trim()
  .min(2)
  .max(35)
  .regex(
    /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/,
    "Invalid BCP-47 locale identifier",
  );

export const vadConfigSchema = z
  .object({
    silenceTimeoutMs: z.number().int().min(100).max(10_000).optional(),
    energyThresholdDb: z.number().min(-90).max(0).optional(),
    bargeInEnabled: z.boolean().optional(),
    maxUtteranceMs: z.number().int().min(1_000).max(120_000).optional(),
  })
  .strict();

export const createAudioMediaSessionSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  idempotencyKey: z
    .string()
    .trim()
    .min(1, "idempotencyKey is required")
    .max(128),
  locale: localeSchema.default("en-US"),
  voiceProfile: z.string().trim().min(1).max(128).default("narrator_neutral"),
  codec: audioCodecSchema.default("OPUS"),
  ttfaMs: z.number().int().min(0).max(60_000).default(140),
  vadEnabled: z.boolean().default(true),
  status: audioSessionStatusSchema.default("ACTIVE"),
  payloadJson: z.record(z.unknown()).default({}),
});

export const updateAudioMediaSessionSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  id: z.string().trim().min(1, "id is required").max(128),
  version: z.number().int().min(1, "version must be a positive integer"),
  locale: localeSchema.optional(),
  voiceProfile: z.string().trim().min(1).max(128).optional(),
  codec: audioCodecSchema.optional(),
  ttfaMs: z.number().int().min(0).max(60_000).optional(),
  vadEnabled: z.boolean().optional(),
  status: audioSessionStatusSchema.optional(),
  payloadJson: z.record(z.unknown()).optional(),
});

export const listAudioMediaSessionsQuerySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  locale: localeSchema.optional(),
  status: audioSessionStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export const deleteAudioMediaSessionSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  id: z.string().trim().min(1, "id is required").max(128),
});

export type CreateAudioMediaSessionSchemaInput = z.infer<
  typeof createAudioMediaSessionSchema
>;
export type UpdateAudioMediaSessionSchemaInput = z.infer<
  typeof updateAudioMediaSessionSchema
>;
export type ListAudioMediaSessionsQueryInput = z.infer<
  typeof listAudioMediaSessionsQuerySchema
>;
export type DeleteAudioMediaSessionSchemaInput = z.infer<
  typeof deleteAudioMediaSessionSchema
>;
