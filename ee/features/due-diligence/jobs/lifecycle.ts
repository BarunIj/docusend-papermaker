import { createHash } from "node:crypto";

export const PIPELINE_VERSION = "diligence-v2-extraction-2026-11-30";
export const LEASE_TIMEOUT_MS = 5 * 60_000;
export const MAX_AUDIT_ATTEMPTS = 3;

/** A crashed worker may have lost its heartbeat before persisting it. */
export function interruptedAudit(now = new Date()) {
  return {
    status: "PROCESSING",
    OR: [
      { heartbeatAt: null },
      { heartbeatAt: { lt: new Date(now.getTime() - LEASE_TIMEOUT_MS) } },
    ],
  };
}

/** Verification is attached to exact documents and versions, never a later replacement. */
export function verifiedEvidenceIsCurrent(
  documentIds: string[],
  verifiedVersionIds: string[],
  currentVersions: ReadonlyMap<string, string>,
): boolean {
  if (!documentIds.length) return false;
  const currentIds = documentIds.map((id) => currentVersions.get(id));
  const verified = new Set(verifiedVersionIds);
  return (
    currentIds.length === verified.size &&
    currentIds.every((id) => id !== undefined && verified.has(id))
  );
}

/** Pure default-deny membership policy, also exercised by worker tests. */
export function canProcessAuditMembership(
  membership: { status: string; blockedAt: Date | null; role: string } | null,
  assignedRoom: boolean,
): boolean {
  return Boolean(
    membership &&
    membership.status === "ACTIVE" &&
    !membership.blockedAt &&
    (["ADMIN", "MANAGER", "MEMBER"].includes(membership.role) ||
      (membership.role === "DATAROOM_MEMBER" && assignedRoom)),
  );
}

export function extractionCacheKey(
  hash: string,
  options: {
    provider?: string;
    model?: string;
    aiEnabled?: boolean;
    tokenBudget?: number;
  },
): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        hash,
        pipeline: PIPELINE_VERSION,
        provider: options.aiEnabled ? options.provider : undefined,
        model: options.aiEnabled ? options.model : undefined,
        aiEnabled: Boolean(options.aiEnabled),
        tokenBudget: options.aiEnabled ? options.tokenBudget : undefined,
      }),
    )
    .digest("hex");
}

export async function retryOperation<T>(
  operation: (attempt: number) => Promise<T>,
  options: {
    attempts?: number;
    signal?: AbortSignal;
    shouldRetry?: (error: unknown) => boolean;
    wait?: (milliseconds: number) => Promise<void>;
  } = {},
): Promise<T> {
  const count = Math.max(1, Math.min(3, options.attempts ?? 3));
  for (let attempt = 1; attempt <= count; attempt++) {
    options.signal?.throwIfAborted();
    try {
      return await operation(attempt);
    } catch (error) {
      options.signal?.throwIfAborted();
      if (attempt === count || options.shouldRetry?.(error) === false)
        throw error;
      await (
        options.wait ??
        ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
      )(250 * 2 ** (attempt - 1));
    }
  }
  throw new Error("Retry limit exhausted");
}
