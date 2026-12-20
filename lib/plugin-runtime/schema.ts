import { z } from "zod";
import {
  ALLOWED_CAPABILITIES,
  DISALLOWED_CAPABILITIES,
  EXTENSION_STATUSES,
  type AllowedCapability,
} from "./types";

const allowedCapabilitySet = new Set<string>(ALLOWED_CAPABILITIES);
const disallowedCapabilitySet = new Set<string>(DISALLOWED_CAPABILITIES);

export interface CapabilityManifestValidationResult {
  valid: boolean;
  allowed: AllowedCapability[];
  denied: string[];
}

export function validateCapabilityManifest(
  capabilities: readonly string[],
): CapabilityManifestValidationResult {
  const allowed: AllowedCapability[] = [];
  const denied: string[] = [];

  for (const cap of capabilities) {
    const normalized = cap.trim();
    if (allowedCapabilitySet.has(normalized)) {
      if (!allowed.includes(normalized as AllowedCapability)) {
        allowed.push(normalized as AllowedCapability);
      }
    } else if (
      disallowedCapabilitySet.has(normalized) ||
      !allowedCapabilitySet.has(normalized)
    ) {
      if (!denied.includes(normalized)) {
        denied.push(normalized);
      }
    }
  }

  return {
    valid: denied.length === 0 && allowed.length > 0,
    allowed,
    denied,
  };
}

export const capabilitySchema = z.enum(ALLOWED_CAPABILITIES);

export const extensionStatusSchema = z.enum(EXTENSION_STATUSES);

export const capabilitiesManifestSchema = z
  .array(z.string().min(1))
  .min(1, "At least one capability must be declared.")
  .max(16, "Too many capabilities declared.")
  .superRefine((caps, ctx) => {
    const check = validateCapabilityManifest(caps);
    if (!check.valid) {
      const deniedList = check.denied.join(", ");
      const explicitDisallowed = check.denied.filter((c) =>
        disallowedCapabilitySet.has(c),
      );
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          explicitDisallowed.length > 0
            ? `Disallowed sandbox capabilities requested: ${explicitDisallowed.join(", ")}.`
            : `Unsupported capabilities requested: ${deniedList}. Allowed: ${ALLOWED_CAPABILITIES.join(", ")}.`,
      });
    }
  })
  .transform((caps) => validateCapabilityManifest(caps).allowed);

export const createExtensionSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required.").max(128),
  idempotencyKey: z
    .string()
    .trim()
    .min(1, "idempotencyKey is required.")
    .max(255),
  pluginKey: z
    .string()
    .trim()
    .min(1, "pluginKey is required.")
    .max(128)
    .regex(
      /^[a-z0-9][a-z0-9._-]*$/i,
      "pluginKey must contain only alphanumeric characters, dots, underscores, or hyphens.",
    ),
  hookPoint: z.string().trim().min(1, "hookPoint is required.").max(128),
  capabilities: capabilitiesManifestSchema,
  coldStartMs: z
    .number()
    .int("coldStartMs must be an integer.")
    .min(0)
    .max(60_000)
    .default(12),
  payload: z.record(z.unknown()).default({}),
});

export const updateExtensionSchema = z
  .object({
    teamId: z.string().trim().min(1, "teamId is required.").max(128),
    id: z.string().trim().min(1, "id is required.").max(128),
    expectedVersion: z
      .number()
      .int("expectedVersion must be an integer.")
      .positive("expectedVersion must be positive."),
    hookPoint: z.string().trim().min(1).max(128).optional(),
    capabilities: capabilitiesManifestSchema.optional(),
    coldStartMs: z.number().int().min(0).max(60_000).optional(),
    status: extensionStatusSchema.optional(),
    payload: z.record(z.unknown()).optional(),
  })
  .refine(
    (data) =>
      data.hookPoint !== undefined ||
      data.capabilities !== undefined ||
      data.coldStartMs !== undefined ||
      data.status !== undefined ||
      data.payload !== undefined,
    { message: "At least one mutable field must be provided." },
  );

export const deleteExtensionSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required.").max(128),
  id: z.string().trim().min(1, "id is required.").max(128),
});

export type CreateExtensionInput = z.input<typeof createExtensionSchema>;
export type ParsedCreateExtensionInput = z.output<typeof createExtensionSchema>;
export type UpdateExtensionInput = z.input<typeof updateExtensionSchema>;
export type ParsedUpdateExtensionInput = z.output<typeof updateExtensionSchema>;
export type DeleteExtensionInput = z.input<typeof deleteExtensionSchema>;
