import { z } from "zod";

import { FEDERATION_LINK_STATUSES } from "./types";

const DOMAIN_REGEX = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export const FederationLinkStatusSchema = z.enum(FEDERATION_LINK_STATUSES);

export const PartnerOrgDomainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(4, "partnerOrgDomain must be at least 4 characters.")
  .max(253, "partnerOrgDomain must be at most 253 characters.")
  .refine(
    (value) => DOMAIN_REGEX.test(value),
    "partnerOrgDomain must be a valid bare domain (e.g. partner.example.com).",
  );

export const CapabilitySchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(2, "Capability name must be at least 2 characters.")
  .max(64, "Capability name must be at most 64 characters.")
  .regex(
    /^[a-z0-9][a-z0-9._:-]*$/,
    "Capability must contain only lowercase letters, digits, '.', '_', ':', or '-'.",
  );

export const CreateFederationLinkSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required.").max(128),
  idempotencyKey: z
    .string()
    .trim()
    .min(4, "idempotencyKey must be at least 4 characters.")
    .max(128, "idempotencyKey must be at most 128 characters."),
  partnerOrgDomain: PartnerOrgDomainSchema,
  partnerCaps: z
    .array(CapabilitySchema)
    .min(1, "At least one partner capability is required.")
    .max(32, "At most 32 partner capabilities are allowed."),
  localCaps: z.array(CapabilitySchema).min(1).max(32).optional(),
  handshakeLatencyMs: z
    .number()
    .int()
    .min(0, "handshakeLatencyMs must be non-negative.")
    .max(10_000, "handshakeLatencyMs cannot exceed 10000ms.")
    .optional(),
  payloadJson: z.record(z.unknown()).optional(),
});

export const UpdateFederationLinkSchema = z
  .object({
    id: z.string().trim().min(1, "id is required.").max(128),
    teamId: z.string().trim().min(1, "teamId is required.").max(128),
    expectedVersion: z
      .number()
      .int()
      .min(1, "expectedVersion must be a positive integer."),
    status: FederationLinkStatusSchema.optional(),
    partnerCaps: z.array(CapabilitySchema).min(1).max(32).optional(),
    localCaps: z.array(CapabilitySchema).min(1).max(32).optional(),
    handshakeLatencyMs: z.number().int().min(0).max(10_000).optional(),
    payloadJson: z.record(z.unknown()).optional(),
  })
  .refine(
    (data) =>
      data.status !== undefined ||
      data.partnerCaps !== undefined ||
      data.localCaps !== undefined ||
      data.handshakeLatencyMs !== undefined ||
      data.payloadJson !== undefined,
    {
      message: "At least one field to update must be provided.",
    },
  );

export const DeleteFederationLinkSchema = z.object({
  id: z.string().trim().min(1, "id is required.").max(128),
  teamId: z.string().trim().min(1, "teamId is required.").max(128),
});

export const ListFederationLinksQuerySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required.").max(128),
  status: FederationLinkStatusSchema.optional(),
  partnerOrgDomain: PartnerOrgDomainSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
