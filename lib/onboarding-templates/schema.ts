import { z } from "zod";

import {
  ONBOARDING_PROGRESS_STATUSES,
  ONBOARDING_SOURCE_SYSTEMS,
} from "./types";

export const onboardingStatusSchema = z.enum(ONBOARDING_PROGRESS_STATUSES);

export const sourceSystemSchema = z.enum(ONBOARDING_SOURCE_SYSTEMS);

export const teamIdSchema = z
  .string()
  .trim()
  .min(1, "teamId is required")
  .max(128, "teamId exceeds maximum length");

export const recordIdSchema = z
  .string()
  .trim()
  .min(1, "id is required")
  .max(128, "id exceeds maximum length");

export const templateSlugSchema = z
  .string()
  .trim()
  .min(2, "templateSlug must be at least 2 characters")
  .max(96, "templateSlug must be at most 96 characters")
  .regex(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    "templateSlug must be lowercase kebab-case",
  );

export const idempotencyKeySchema = z
  .string()
  .trim()
  .min(4, "idempotencyKey must be at least 4 characters")
  .max(128, "idempotencyKey must be at most 128 characters")
  .regex(
    /^[a-zA-Z0-9._:-]+$/,
    "idempotencyKey may only contain alphanumeric, '.', '_', ':', or '-' characters",
  );

export const payloadJsonSchema = z
  .record(z.unknown())
  .refine(
    (obj) => Object.keys(obj).length <= 100,
    "payloadJson may contain at most 100 top-level keys",
  );

export const createOnboardingProgressSchema = z
  .object({
    teamId: teamIdSchema,
    idempotencyKey: idempotencyKeySchema,
    templateSlug: templateSlugSchema,
    sourceSystem: sourceSystemSchema.default("csv"),
    currentStep: z.number().int().min(1).max(12).default(1),
    totalSteps: z.number().int().min(1).max(12).default(4),
    importedItems: z.number().int().min(0).max(1_000_000).default(0),
    status: onboardingStatusSchema.default("DRAFT"),
    payloadJson: payloadJsonSchema.default({}),
  })
  .refine((data) => data.currentStep <= data.totalSteps, {
    message: "currentStep cannot exceed totalSteps",
    path: ["currentStep"],
  })
  .refine(
    (data) =>
      data.status !== "COMPLETED" || data.currentStep === data.totalSteps,
    {
      message: "status cannot be COMPLETED before reaching totalSteps",
      path: ["status"],
    },
  );

export const patchOnboardingProgressSchema = z
  .object({
    id: recordIdSchema,
    teamId: teamIdSchema,
    expectedVersion: z.number().int().min(1, "expectedVersion must be >= 1"),
    action: z
      .enum(["advance", "update", "mark_degraded", "recover"])
      .optional(),
    currentStep: z.number().int().min(1).max(12).optional(),
    importedItems: z.number().int().min(0).max(1_000_000).optional(),
    status: onboardingStatusSchema.optional(),
    sourceSystem: sourceSystemSchema.optional(),
    payloadJson: payloadJsonSchema.optional(),
  })
  .refine(
    (data) =>
      data.action !== undefined ||
      data.currentStep !== undefined ||
      data.importedItems !== undefined ||
      data.status !== undefined ||
      data.sourceSystem !== undefined ||
      data.payloadJson !== undefined,
    {
      message: "At least one update field or action must be provided",
    },
  );

export const listOnboardingProgressQuerySchema = z.object({
  teamId: teamIdSchema,
  templateSlug: templateSlugSchema.optional(),
  status: onboardingStatusSchema.optional(),
  sourceSystem: sourceSystemSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
});

export const deleteOnboardingProgressSchema = z.object({
  id: recordIdSchema,
  teamId: teamIdSchema,
  expectedVersion: z.coerce.number().int().min(1).optional(),
});

export type ValidatedCreateOnboardingProgress = z.infer<
  typeof createOnboardingProgressSchema
>;
export type ValidatedPatchOnboardingProgress = z.infer<
  typeof patchOnboardingProgressSchema
>;
export type ValidatedListOnboardingProgressQuery = z.infer<
  typeof listOnboardingProgressQuerySchema
>;
export type ValidatedDeleteOnboardingProgress = z.infer<
  typeof deleteOnboardingProgressSchema
>;
