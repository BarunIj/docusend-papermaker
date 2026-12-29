import { z } from "zod";
import {
  PDF_BLOCK_KINDS,
  PDF_EXPORT_FORMATS,
  PDF_EXPORT_STATUSES,
  PDF_ORIENTATIONS,
  PDF_PAGE_SIZES,
} from "./types";

const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;

export const pdfExportStatusSchema = z.enum(PDF_EXPORT_STATUSES);

export const pdfExportFormatSchema = z.enum(PDF_EXPORT_FORMATS);

export const pdfPageSizeSchema = z.enum(PDF_PAGE_SIZES);

export const pdfOrientationSchema = z.enum(PDF_ORIENTATIONS);

export const pdfBlockKindSchema = z.enum(PDF_BLOCK_KINDS);

export const pdfBrandThemeSchema = z.object({
  brandName: z.string().trim().min(1).max(120).optional(),
  logoUrl: z.string().url().max(500).optional(),
  primaryColor: z
    .string()
    .regex(HEX_COLOR_REGEX, "primaryColor must be a 6-digit hex color")
    .default("#111827"),
  accentColor: z
    .string()
    .regex(HEX_COLOR_REGEX, "accentColor must be a 6-digit hex color")
    .default("#2563EB"),
  fontFamily: z.string().trim().min(1).max(80).default("Inter"),
  headerText: z.string().trim().max(240).optional(),
  footerText: z.string().trim().max(240).optional(),
  watermarkText: z.string().trim().max(120).optional(),
});

export const pdfTemplateBlockSchema = z.object({
  id: z.string().trim().min(1).max(64),
  kind: pdfBlockKindSchema,
  content: z.string().max(10_000),
  style: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .optional(),
});

export const createExportJobSchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  idempotencyKey: z.string().trim().min(4).max(128),
  documentId: z.string().trim().min(1).max(128),
  templateKey: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(
      /^[a-zA-Z0-9._:/-]+$/,
      "templateKey may only contain alphanumeric characters and . _ : / -",
    ),
  format: pdfExportFormatSchema.default("PDF_A"),
  locale: z.string().trim().min(2).max(24).default("en-US"),
  pageSize: pdfPageSizeSchema.default("A4"),
  orientation: pdfOrientationSchema.default("portrait"),
  brand: pdfBrandThemeSchema.default({
    primaryColor: "#111827",
    accentColor: "#2563EB",
    fontFamily: "Inter",
  }),
  blocks: z.array(pdfTemplateBlockSchema).min(1).max(200),
  metadata: z.record(z.string(), z.unknown()).optional(),
  renderMs: z.number().int().min(1).max(120_000).optional(),
  status: pdfExportStatusSchema.optional(),
});

export const updateExportJobSchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  id: z.string().trim().min(1).max(128),
  expectedVersion: z.number().int().min(1),
  status: pdfExportStatusSchema,
  renderMs: z.number().int().min(1).max(120_000).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const listExportJobsQuerySchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  documentId: z.string().trim().min(1).max(128).optional(),
  status: pdfExportStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const deleteExportJobQuerySchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  id: z.string().trim().min(1).max(128),
});

export type CreateExportJobSchemaInput = z.input<typeof createExportJobSchema>;
export type CreateExportJobSchemaOutput = z.output<
  typeof createExportJobSchema
>;
export type UpdateExportJobSchemaOutput = z.output<
  typeof updateExportJobSchema
>;
export type ListExportJobsQueryOutput = z.output<
  typeof listExportJobsQuerySchema
>;
export type DeleteExportJobQueryOutput = z.output<
  typeof deleteExportJobQuerySchema
>;
