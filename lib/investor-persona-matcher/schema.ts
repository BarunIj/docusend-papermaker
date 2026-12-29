import { z } from "zod";

import { INVESTOR_PERSONA_STATUSES } from "./types";

const domainRegex = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

export const investorPersonaStatusSchema = z.enum(INVESTOR_PERSONA_STATUSES);

export const behavioralSignalsSchema = z
  .object({
    pageViews: z.number().int().min(0).max(1_000_000).optional(),
    dwellSeconds: z.number().min(0).max(10_000_000).optional(),
    sectionsViewed: z
      .array(z.string().trim().min(1).max(120))
      .max(100)
      .optional(),
    downloads: z.number().int().min(0).max(100_000).optional(),
    submittedQuestions: z.boolean().optional(),
    thesisKeywords: z
      .array(z.string().trim().min(1).max(80))
      .max(50)
      .optional(),
  })
  .strict();

export const createInvestorPersonaMatchSchema = z
  .object({
    teamId: z.string().trim().min(1).max(128),
    idempotencyKey: z.string().trim().min(1).max(128),
    inviteDomain: z
      .string()
      .trim()
      .toLowerCase()
      .min(3)
      .max(253)
      .refine((value) => domainRegex.test(value), {
        message: "inviteDomain must be a valid domain name (e.g. acme.com).",
      }),
    gdprOptOut: z.boolean().optional().default(false),
    gdprOptOutReason: z.string().trim().max(500).nullable().optional(),
    behavioralSignals: behavioralSignalsSchema.optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
    status: investorPersonaStatusSchema.optional(),
  })
  .strict();

export const updateInvestorPersonaMatchSchema = z
  .object({
    teamId: z.string().trim().min(1).max(128),
    id: z.string().trim().min(1).max(128),
    expectedVersion: z.number().int().min(1),
    status: investorPersonaStatusSchema.optional(),
    gdprOptOut: z.boolean().optional(),
    gdprOptOutReason: z.string().trim().max(500).nullable().optional(),
    behavioralSignals: behavioralSignalsSchema.optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();

export const listInvestorPersonaMatchesQuerySchema = z
  .object({
    teamId: z.string().trim().min(1).max(128),
    inviteDomain: z.string().trim().toLowerCase().min(1).max(253).optional(),
    status: investorPersonaStatusSchema.optional(),
    limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  })
  .strict();

export const deleteInvestorPersonaMatchQuerySchema = z
  .object({
    teamId: z.string().trim().min(1).max(128),
    id: z.string().trim().min(1).max(128),
  })
  .strict();

export type CreateInvestorPersonaMatchSchemaInput = z.infer<
  typeof createInvestorPersonaMatchSchema
>;
export type UpdateInvestorPersonaMatchSchemaInput = z.infer<
  typeof updateInvestorPersonaMatchSchema
>;
export type ListInvestorPersonaMatchesQuery = z.infer<
  typeof listInvestorPersonaMatchesQuerySchema
>;
export type DeleteInvestorPersonaMatchQuery = z.infer<
  typeof deleteInvestorPersonaMatchQuerySchema
>;
