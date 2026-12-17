import { z } from "zod";

export const MAX_READINESS_ITEMS = 80;

export const READINESS_SECTIONS = [
  "Corporate",
  "Financial",
  "Commercial",
  "Legal",
  "People",
  "Technology",
  "Industry",
] as const;

export const readinessItemSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9:-]{1,100}$/),
    title: z.string().trim().min(1).max(120),
    section: z.enum(READINESS_SECTIONS),
    requirement: z.enum(["required", "optional", "not-applicable"]),
    phrases: z.array(z.string().trim().min(2).max(100)).max(12),
    confirmation: z
      .object({
        documentId: z.string().min(1).max(128),
        version: z.string().min(1).max(180),
      })
      .strict()
      .optional(),
  })
  .strict();

export const readinessChecklistSchema = z
  .object({
    sector: z.string().regex(/^[a-z0-9-]{1,60}$/),
    items: z.array(readinessItemSchema).min(1).max(MAX_READINESS_ITEMS),
  })
  .strict()
  .refine(
    ({ items }) => new Set(items.map((item) => item.id)).size === items.length,
    {
      path: ["items"],
      message: "Each checklist item must have a unique ID.",
    },
  );

export const updateReadinessSchema = z
  .object({
    revision: z.number().int().min(0).max(2_147_483_646),
    checklist: readinessChecklistSchema,
  })
  .strict();

export type ReadinessItem = z.infer<typeof readinessItemSchema>;
export type ReadinessChecklist = z.infer<typeof readinessChecklistSchema>;
