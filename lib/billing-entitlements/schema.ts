import { z } from "zod";

import { BILLING_ENTITLEMENT_STATUSES } from "./types";

export const billingEntitlementStatusSchema = z.enum(
  BILLING_ENTITLEMENT_STATUSES,
);

const isoDateTimeStringSchema = z
  .string()
  .trim()
  .min(1, "Timestamp is required.")
  .refine((value) => !Number.isNaN(Date.parse(value)), {
    message: "Must be a valid ISO-8601 date-time string.",
  });

const meterKeySchema = z
  .string()
  .trim()
  .min(1, "meterKey is required.")
  .max(128, "meterKey must be at most 128 characters.")
  .regex(
    /^[a-zA-Z0-9._:-]+$/,
    "meterKey may only contain letters, digits, dots, underscores, colons, and hyphens.",
  );

export const createBillingEntitlementSchema = z
  .object({
    teamId: z.string().trim().min(1, "teamId is required.").max(128),
    idempotencyKey: z
      .string()
      .trim()
      .min(1, "idempotencyKey is required.")
      .max(255),
    planTier: z.string().trim().min(1).max(64).default("pro"),
    meterKey: meterKeySchema,
    quotaLimit: z.number().int().min(0).max(1_000_000_000).default(1000),
    usedUnits: z.number().int().min(0).max(1_000_000_000).default(0),
    periodStart: isoDateTimeStringSchema,
    periodEnd: isoDateTimeStringSchema,
    status: billingEntitlementStatusSchema.default("ACTIVE"),
    payloadJson: z.record(z.unknown()).default({}),
  })
  .refine((data) => Date.parse(data.periodEnd) > Date.parse(data.periodStart), {
    message: "periodEnd must be strictly after periodStart.",
    path: ["periodEnd"],
  });

export const patchBillingEntitlementSchema = z
  .object({
    id: z.string().trim().min(1, "id is required.").max(128),
    teamId: z.string().trim().min(1, "teamId is required.").max(128),
    expectedVersion: z.number().int().min(1, "expectedVersion must be >= 1."),
    planTier: z.string().trim().min(1).max(64).optional(),
    quotaLimit: z.number().int().min(0).max(1_000_000_000).optional(),
    usedUnits: z.number().int().min(0).max(1_000_000_000).optional(),
    incrementUnits: z.number().int().min(0).max(1_000_000_000).optional(),
    periodStart: isoDateTimeStringSchema.optional(),
    periodEnd: isoDateTimeStringSchema.optional(),
    status: billingEntitlementStatusSchema.optional(),
    payloadJson: z.record(z.unknown()).optional(),
  })
  .refine(
    (data) =>
      !(data.usedUnits !== undefined && data.incrementUnits !== undefined),
    {
      message: "Specify either usedUnits or incrementUnits, not both.",
      path: ["incrementUnits"],
    },
  )
  .refine(
    (data) => {
      if (data.periodStart && data.periodEnd) {
        return Date.parse(data.periodEnd) > Date.parse(data.periodStart);
      }
      return true;
    },
    {
      message: "periodEnd must be strictly after periodStart.",
      path: ["periodEnd"],
    },
  );

export const listBillingEntitlementsSchema = z
  .object({
    teamId: z.string().trim().min(1, "teamId is required.").max(128),
    meterKey: meterKeySchema.optional(),
    status: billingEntitlementStatusSchema.optional(),
    planTier: z.string().trim().min(1).max(64).optional(),
    windowStart: isoDateTimeStringSchema.optional(),
    windowEnd: isoDateTimeStringSchema.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .refine(
    (data) => {
      if (data.windowStart && data.windowEnd) {
        return Date.parse(data.windowEnd) >= Date.parse(data.windowStart);
      }
      return true;
    },
    {
      message: "windowEnd must be greater than or equal to windowStart.",
      path: ["windowEnd"],
    },
  );

export const deleteBillingEntitlementSchema = z.object({
  id: z.string().trim().min(1, "id is required.").max(128),
  teamId: z.string().trim().min(1, "teamId is required.").max(128),
  expectedVersion: z.coerce.number().int().min(1).optional(),
});

export type CreateBillingEntitlementSchemaInput = z.infer<
  typeof createBillingEntitlementSchema
>;
export type PatchBillingEntitlementSchemaInput = z.infer<
  typeof patchBillingEntitlementSchema
>;
export type ListBillingEntitlementsSchemaInput = z.infer<
  typeof listBillingEntitlementsSchema
>;
export type DeleteBillingEntitlementSchemaInput = z.infer<
  typeof deleteBillingEntitlementSchema
>;
