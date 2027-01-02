import { z } from "zod";

import { DUAL_CUSTODY_RELEASE_STATUSES } from "./types";

export const dualCustodyReleaseStatusSchema = z.enum(
  DUAL_CUSTODY_RELEASE_STATUSES,
);

export const approvalEntrySchema = z.object({
  approverUserId: z.string().trim().min(1).max(128),
  decision: z.enum(["APPROVE", "REJECT"]),
  decidedAt: z.string().datetime(),
  note: z.string().max(1000).optional(),
});

export const createDualCustodyReleaseSchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  idempotencyKey: z.string().trim().min(1).max(128),
  folderId: z.string().trim().min(1).max(128),
  requiredQuorum: z.number().int().min(1).max(10).default(2),
  payloadJson: z.record(z.unknown()).default({}),
});

export const updateDualCustodyReleaseSchema = z
  .object({
    id: z.string().trim().min(1).max(128),
    teamId: z.string().trim().min(1).max(128),
    expectedVersion: z.number().int().min(1),
    decision: z.enum(["APPROVE", "REJECT"]).optional(),
    note: z.string().max(1000).optional(),
    status: dualCustodyReleaseStatusSchema.optional(),
    payloadJson: z.record(z.unknown()).optional(),
  })
  .refine(
    (data) =>
      data.decision !== undefined ||
      data.status !== undefined ||
      data.payloadJson !== undefined,
    {
      message:
        "At least one of decision, status, or payloadJson must be provided.",
    },
  );

export const deleteDualCustodyReleaseSchema = z.object({
  id: z.string().trim().min(1).max(128),
  teamId: z.string().trim().min(1).max(128),
});

export const listDualCustodyReleaseQuerySchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  folderId: z.string().trim().min(1).max(128).optional(),
  status: dualCustodyReleaseStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
