import { z } from "zod";

export const OFFLINE_BRIEFCASE_FEATURE_ID = "R35-F70";
export const OFFLINE_BRIEFCASE_CIPHER = "AES-256-GCM";

export const BriefcaseStatusSchema = z.enum([
  "ACTIVE",
  "WIPED",
  "EXPIRED",
  "REVOKED",
]);
export type BriefcaseStatus = z.infer<typeof BriefcaseStatusSchema>;

export const CreateBriefcaseSchema = z.object({
  documentId: z.string().trim().min(1).max(128),
  recipientUserId: z.string().trim().min(1).max(128),
  title: z.string().trim().min(1).max(200),
  plaintextContent: z.string().min(1).max(250_000),
  execBriefSummary: z.string().trim().min(1).max(8_000),
  leaseTtlSeconds: z
    .number()
    .int()
    .min(60)
    .max(30 * 24 * 3600)
    .default(86_400),
  maxClockSkewSec: z.number().int().min(0).max(300).default(60),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
});
export type CreateBriefcaseInput = z.infer<typeof CreateBriefcaseSchema>;

export const PatchBriefcaseSchema = z.object({
  id: z.string().trim().min(1).max(128),
  expectedVersion: z.number().int().min(1),
  action: z.enum(["RENEW_LEASE", "REMOTE_WIPE", "DECRYPT_VERIFY"]),
  leaseTtlSeconds: z
    .number()
    .int()
    .min(60)
    .max(30 * 24 * 3600)
    .optional(),
  clientClockIso: z.string().datetime().optional(),
  reason: z.string().trim().min(1).max(500).optional(),
});
export type PatchBriefcaseInput = z.infer<typeof PatchBriefcaseSchema>;

export const DeleteBriefcaseSchema = z.object({
  id: z.string().trim().min(1).max(128),
});

export const ListBriefcaseQuerySchema = z.object({
  status: BriefcaseStatusSchema.optional(),
  recipientUserId: z.string().trim().min(1).max(128).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export interface OfflineBriefcaseRecord {
  id: string;
  teamId: string;
  documentId: string;
  recipientUserId: string;
  title: string;
  status: BriefcaseStatus;
  cipherAlgorithm: string;
  encryptedPayloadB64: string;
  ivHex: string;
  authTagHex: string;
  leaseTokenSignature: string;
  leaseExpiresAt: string;
  maxClockSkewSec: number;
  execBriefDigest: string;
  wipedAt: string | null;
  idempotencyKey: string | null;
  version: number;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OfflineBriefcaseUsageEventRecord {
  id: string;
  teamId: string;
  bundleId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: Record<string, unknown>;
  createdAt: string;
}

export class OfflineBriefcaseError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    httpStatus: number,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "OfflineBriefcaseError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}
