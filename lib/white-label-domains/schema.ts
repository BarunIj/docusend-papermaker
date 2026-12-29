import { z } from "zod";

import {
  ISOLATE_CPU_MS_DEFAULT,
  ISOLATE_CPU_MS_MAX,
  ISOLATE_CPU_MS_MIN,
  ISOLATE_MEMORY_MB_DEFAULT,
  ISOLATE_MEMORY_MB_MAX,
  ISOLATE_MEMORY_MB_MIN,
} from "./types";

const IPV4_REGEX = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const LABEL_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TLD_REGEX = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/;
const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/i;

const FORBIDDEN_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
]);

const FORBIDDEN_SUFFIXES = [
  ".localhost",
  ".local",
  ".localdomain",
  ".internal",
  ".arpa",
];

export function isValidFqdnHostname(raw: string): boolean {
  const normalized = raw.trim().toLowerCase();
  if (!normalized || normalized.length > 253) return false;
  if (
    normalized.includes("*") ||
    normalized.includes(":") ||
    normalized.includes("/") ||
    normalized.includes("\\") ||
    normalized.includes("@") ||
    /\s/.test(normalized)
  ) {
    return false;
  }
  if (normalized.startsWith(".") || normalized.endsWith(".")) return false;
  if (FORBIDDEN_HOSTNAMES.has(normalized)) return false;
  if (FORBIDDEN_SUFFIXES.some((suffix) => normalized.endsWith(suffix))) {
    return false;
  }
  if (IPV4_REGEX.test(normalized)) return false;

  const labels = normalized.split(".");
  if (labels.length < 2) return false;

  for (const label of labels) {
    if (!LABEL_REGEX.test(label)) return false;
  }

  const tld = labels[labels.length - 1];
  if (!TLD_REGEX.test(tld)) return false;

  return true;
}

export const fqdnHostnameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(4, "Hostname must be a valid FQDN.")
  .max(253, "Hostname exceeds maximum FQDN length of 253 characters.")
  .refine(
    (value) => !value.includes("*"),
    "Wildcard hostnames are not permitted.",
  )
  .refine(
    (value) =>
      !FORBIDDEN_HOSTNAMES.has(value) &&
      !FORBIDDEN_SUFFIXES.some((suffix) => value.endsWith(suffix)),
    "Localhost and internal hostnames are not permitted.",
  )
  .refine(
    (value) => !IPV4_REGEX.test(value) && !value.includes(":"),
    "IP addresses are not permitted; provide a valid FQDN.",
  )
  .refine(
    (value) => isValidFqdnHostname(value),
    "Hostname must be a valid fully qualified domain name (FQDN).",
  );

export const isolateMemoryMbSchema = z
  .number()
  .int("isolateMemoryMb must be an integer.")
  .min(
    ISOLATE_MEMORY_MB_MIN,
    `isolateMemoryMb must be at least ${ISOLATE_MEMORY_MB_MIN} MB.`,
  )
  .max(
    ISOLATE_MEMORY_MB_MAX,
    `isolateMemoryMb must not exceed ${ISOLATE_MEMORY_MB_MAX} MB.`,
  );

export const isolateCpuMsSchema = z
  .number()
  .int("isolateCpuMs must be an integer.")
  .min(
    ISOLATE_CPU_MS_MIN,
    `isolateCpuMs must be at least ${ISOLATE_CPU_MS_MIN} ms.`,
  )
  .max(
    ISOLATE_CPU_MS_MAX,
    `isolateCpuMs must not exceed ${ISOLATE_CPU_MS_MAX} ms.`,
  );

export const whiteLabelDomainStatusSchema = z.enum([
  "PENDING_DNS",
  "DNS_VERIFIED",
  "TLS_PROVISIONING",
  "ACTIVE",
  "SUSPENDED",
  "REVOKED",
]);

export const whiteLabelTlsStatusSchema = z.enum([
  "PENDING",
  "ISSUING",
  "ACTIVE",
  "EXPIRING",
  "FAILED",
  "REVOKED",
]);

export const whiteLabelDomainActionSchema = z.enum([
  "UPDATE_CONFIG",
  "VERIFY_DNS",
  "PROVISION_TLS",
  "SUSPEND",
  "ACTIVATE",
]);

export const payloadJsonSchema = z
  .record(z.string(), z.unknown())
  .refine(
    (obj) => JSON.stringify(obj).length <= 16_384,
    "payloadJson must not exceed 16KB.",
  );

export const createWhiteLabelDomainSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required."),
  hostname: fqdnHostnameSchema,
  idempotencyKey: z
    .string()
    .trim()
    .min(8, "idempotencyKey must be at least 8 characters.")
    .max(128, "idempotencyKey must not exceed 128 characters.")
    .optional(),
  isolateMemoryMb: isolateMemoryMbSchema.default(ISOLATE_MEMORY_MB_DEFAULT),
  isolateCpuMs: isolateCpuMsSchema.default(ISOLATE_CPU_MS_DEFAULT),
  payloadJson: payloadJsonSchema.default({}),
});

export const certificateProvisionSchema = z.object({
  fingerprintSha256: z
    .string()
    .trim()
    .regex(
      SHA256_HEX_REGEX,
      "fingerprintSha256 must be a 64-char hex SHA-256.",
    ),
  issuer: z.string().trim().min(2).max(255),
  expiresAt: z.coerce.date(),
});

export const updateWhiteLabelDomainSchema = z
  .object({
    teamId: z.string().trim().min(1, "teamId is required."),
    id: z.string().trim().min(1, "Domain id is required."),
    version: z.number().int().min(1, "version must be a positive integer."),
    action: whiteLabelDomainActionSchema.default("UPDATE_CONFIG"),
    dnsTxtValue: z.string().trim().min(1).max(512).optional(),
    isolateMemoryMb: isolateMemoryMbSchema.optional(),
    isolateCpuMs: isolateCpuMsSchema.optional(),
    payloadJson: payloadJsonSchema.optional(),
    certificate: certificateProvisionSchema.optional(),
  })
  .superRefine((data, ctx) => {
    if (data.action === "VERIFY_DNS" && !data.dnsTxtValue) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["dnsTxtValue"],
        message: "dnsTxtValue is required when action is VERIFY_DNS.",
      });
    }
  });

export const deleteWhiteLabelDomainSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required."),
  id: z.string().trim().min(1, "Domain id is required."),
  version: z.number().int().min(1).optional(),
});

export const listWhiteLabelDomainsQuerySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required."),
  id: z.string().trim().min(1).optional(),
  status: whiteLabelDomainStatusSchema.optional(),
  hostname: z.string().trim().toLowerCase().optional(),
});

export type CreateWhiteLabelDomainInput = z.infer<
  typeof createWhiteLabelDomainSchema
>;
export type UpdateWhiteLabelDomainInput = z.infer<
  typeof updateWhiteLabelDomainSchema
>;
export type DeleteWhiteLabelDomainInput = z.infer<
  typeof deleteWhiteLabelDomainSchema
>;
export type ListWhiteLabelDomainsQuery = z.infer<
  typeof listWhiteLabelDomainsQuerySchema
>;
