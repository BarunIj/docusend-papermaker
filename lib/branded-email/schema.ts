import { z } from "zod";

const DOMAIN_REGEX =
  /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export const brandedEmailDirectionSchema = z.enum([
  "OUTBOUND",
  "INBOUND_REPLY",
]);

export const brandedEmailStatusSchema = z.enum([
  "QUEUED",
  "DELIVERED",
  "BOUNCED",
  "DEGRADED",
]);

export const senderDomainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .refine((val) => DOMAIN_REGEX.test(val), {
    message: "senderDomain must be a valid fully-qualified domain name.",
  });

export const createBrandedEmailSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required.").max(128),
  idempotencyKey: z
    .string()
    .trim()
    .min(4, "idempotencyKey must be at least 4 characters.")
    .max(128),
  senderDomain: senderDomainSchema,
  recipientEmail: z
    .string()
    .trim()
    .toLowerCase()
    .email("recipientEmail must be a valid email address.")
    .max(320),
  direction: brandedEmailDirectionSchema.default("OUTBOUND"),
  enqueueMs: z.number().int().min(0).max(600_000).optional(),
  payloadJson: z.record(z.unknown()).default({}),
});

export const updateBrandedEmailStatusSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required.").max(128),
  id: z.string().trim().min(1, "id is required.").max(128),
  status: brandedEmailStatusSchema,
  expectedVersion: z
    .number()
    .int()
    .min(1, "expectedVersion must be a positive integer."),
  enqueueMs: z.number().int().min(0).max(600_000).optional(),
  payloadJson: z.record(z.unknown()).optional(),
});

export const deleteBrandedEmailSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required.").max(128),
  id: z.string().trim().min(1, "id is required.").max(128),
  expectedVersion: z.number().int().min(1).optional(),
});

export const listBrandedEmailsQuerySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required.").max(128),
  direction: brandedEmailDirectionSchema.optional(),
  status: brandedEmailStatusSchema.optional(),
  senderDomain: senderDomainSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export type ParsedCreateBrandedEmailInput = z.infer<
  typeof createBrandedEmailSchema
>;
export type ParsedUpdateBrandedEmailStatusInput = z.infer<
  typeof updateBrandedEmailStatusSchema
>;
export type ParsedDeleteBrandedEmailInput = z.infer<
  typeof deleteBrandedEmailSchema
>;
export type ParsedListBrandedEmailsQuery = z.infer<
  typeof listBrandedEmailsQuerySchema
>;
