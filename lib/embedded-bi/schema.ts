import { z } from "zod";
import {
  DEFAULT_CRON_EXPRESSION,
  DEFAULT_JWT_TTL_SECONDS,
  DEFAULT_RENDER_P95_MS,
  EMBEDDED_BI_STATUSES,
  MAX_JWT_TTL_SECONDS,
  MIN_JWT_TTL_SECONDS,
} from "./types";

const CRON_FIELD_REGEX = /^[0-9*/,-]+$/;

export function isValidCronExpression(value: string): boolean {
  const parts = value.trim().split(/\s+/);
  if (parts.length !== 5) {
    return false;
  }
  return parts.every((part) => part.length > 0 && CRON_FIELD_REGEX.test(part));
}

export const reportScheduleStatusSchema = z.enum(EMBEDDED_BI_STATUSES);

export const teamIdSchema = z
  .string()
  .trim()
  .min(1, "teamId is required")
  .max(128, "teamId must be at most 128 characters");

export const scheduleIdSchema = z
  .string()
  .trim()
  .min(1, "id is required")
  .max(128, "id must be at most 128 characters");

export const idempotencyKeySchema = z
  .string()
  .trim()
  .min(4, "idempotencyKey must be at least 4 characters")
  .max(128, "idempotencyKey must be at most 128 characters")
  .regex(
    /^[A-Za-z0-9._:-]+$/,
    "idempotencyKey may only contain alphanumeric characters, dots, underscores, colons, and hyphens",
  );

export const dashboardSlugSchema = z
  .string()
  .trim()
  .min(2, "dashboardSlug must be at least 2 characters")
  .max(100, "dashboardSlug must be at most 100 characters")
  .regex(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    "dashboardSlug must be lowercase kebab-case",
  );

export const cronExpressionSchema = z
  .string()
  .trim()
  .min(9, "cronExpression is too short")
  .max(100, "cronExpression is too long")
  .refine(
    isValidCronExpression,
    "cronExpression must be a valid 5-field cron expression",
  );

export const jwtTtlSecondsSchema = z
  .number()
  .int("jwtTtlSeconds must be an integer")
  .min(
    MIN_JWT_TTL_SECONDS,
    `jwtTtlSeconds must be at least ${MIN_JWT_TTL_SECONDS}`,
  )
  .max(
    MAX_JWT_TTL_SECONDS,
    `jwtTtlSeconds must be at most ${MAX_JWT_TTL_SECONDS}`,
  );

export const renderP95MsSchema = z
  .number()
  .int("renderP95Ms must be an integer")
  .min(1, "renderP95Ms must be at least 1")
  .max(60_000, "renderP95Ms must be at most 60000");

export const payloadJsonSchema = z.record(z.unknown());

export const createReportScheduleSchema = z.object({
  teamId: teamIdSchema,
  idempotencyKey: idempotencyKeySchema,
  dashboardSlug: dashboardSlugSchema,
  cronExpression: cronExpressionSchema
    .optional()
    .default(DEFAULT_CRON_EXPRESSION),
  jwtTtlSeconds: jwtTtlSecondsSchema
    .optional()
    .default(DEFAULT_JWT_TTL_SECONDS),
  renderP95Ms: renderP95MsSchema.optional().default(DEFAULT_RENDER_P95_MS),
  status: reportScheduleStatusSchema.optional().default("ACTIVE"),
  payloadJson: payloadJsonSchema.optional().default({}),
});

export const updateReportScheduleSchema = z
  .object({
    teamId: teamIdSchema,
    id: scheduleIdSchema,
    version: z
      .number()
      .int("version must be an integer")
      .min(1, "version must be at least 1"),
    dashboardSlug: dashboardSlugSchema.optional(),
    cronExpression: cronExpressionSchema.optional(),
    jwtTtlSeconds: jwtTtlSecondsSchema.optional(),
    renderP95Ms: renderP95MsSchema.optional(),
    status: reportScheduleStatusSchema.optional(),
    payloadJson: payloadJsonSchema.optional(),
    rotateEmbedToken: z.boolean().optional().default(false),
  })
  .refine(
    (value) =>
      value.dashboardSlug !== undefined ||
      value.cronExpression !== undefined ||
      value.jwtTtlSeconds !== undefined ||
      value.renderP95Ms !== undefined ||
      value.status !== undefined ||
      value.payloadJson !== undefined ||
      value.rotateEmbedToken === true,
    {
      message: "At least one updatable field or rotateEmbedToken must be set",
    },
  );

export const deleteReportScheduleSchema = z.object({
  teamId: teamIdSchema,
  id: scheduleIdSchema,
  version: z.number().int().min(1).optional(),
});

export const listReportSchedulesQuerySchema = z.object({
  teamId: teamIdSchema,
  status: reportScheduleStatusSchema.optional(),
  dashboardSlug: dashboardSlugSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
});

export type CreateReportScheduleValidated = z.infer<
  typeof createReportScheduleSchema
>;
export type UpdateReportScheduleValidated = z.infer<
  typeof updateReportScheduleSchema
>;
export type DeleteReportScheduleValidated = z.infer<
  typeof deleteReportScheduleSchema
>;
export type ListReportSchedulesValidated = z.infer<
  typeof listReportSchedulesQuerySchema
>;
