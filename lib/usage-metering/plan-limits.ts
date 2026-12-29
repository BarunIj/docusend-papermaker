import {
  PlanLimits,
  PlanTier,
  TeamPlanQuotaRecord,
  UsageMeteringError,
  UsageMetric,
} from "./types";

export const UNLIMITED_QUOTA = -1;

export const MAX_FIRST_LINK_FILE_SIZE_BYTES = 50 * 1024 * 1024;

export const PLAN_LIMITS: Readonly<Record<PlanTier, Readonly<PlanLimits>>> = {
  FREE: {
    links: 3,
    documents: 3,
    datarooms: 0,
    aiCredits: 5,
  },
  PRO: {
    links: 100,
    documents: 100,
    datarooms: 5,
    aiCredits: 200,
  },
  AGENCY: {
    links: UNLIMITED_QUOTA,
    documents: UNLIMITED_QUOTA,
    datarooms: 50,
    aiCredits: 2000,
  },
};

export function getPlanLimits(planTier: PlanTier): PlanLimits {
  const limits = PLAN_LIMITS[planTier];
  return {
    links: limits.links,
    documents: limits.documents,
    datarooms: limits.datarooms,
    aiCredits: limits.aiCredits,
  };
}

export function getMetricUsage(
  quota: Pick<
    TeamPlanQuotaRecord,
    "linksUsed" | "documentsUsed" | "dataroomsUsed" | "aiCreditsUsed"
  >,
  metric: UsageMetric,
): number {
  switch (metric) {
    case "links":
      return quota.linksUsed;
    case "documents":
      return quota.documentsUsed;
    case "datarooms":
      return quota.dataroomsUsed;
    case "aiCredits":
      return quota.aiCreditsUsed;
  }
}

export function assertWithinQuota(
  quota: Pick<
    TeamPlanQuotaRecord,
    | "planTier"
    | "linksUsed"
    | "documentsUsed"
    | "dataroomsUsed"
    | "aiCreditsUsed"
  >,
  metric: UsageMetric,
  delta: number,
): void {
  if (!Number.isInteger(delta) || delta <= 0) {
    throw new UsageMeteringError(
      400,
      "INVALID_USAGE_DELTA",
      "Usage delta must be a positive integer.",
      { metric, delta },
    );
  }

  const limit = PLAN_LIMITS[quota.planTier][metric];
  if (limit === UNLIMITED_QUOTA) {
    return;
  }

  const currentUsage = getMetricUsage(quota, metric);
  const projectedUsage = currentUsage + delta;

  if (projectedUsage > limit) {
    throw new UsageMeteringError(
      402,
      "PLAN_LIMIT_EXCEEDED",
      `Plan tier ${quota.planTier} limit exceeded for ${metric} (${currentUsage}/${limit}, requested +${delta}). Upgrade required.`,
      {
        planTier: quota.planTier,
        metric,
        currentUsage,
        limit,
        requestedDelta: delta,
      },
    );
  }
}

export function isUpgradeNeeded(
  quota: Pick<
    TeamPlanQuotaRecord,
    | "planTier"
    | "linksUsed"
    | "documentsUsed"
    | "dataroomsUsed"
    | "aiCreditsUsed"
  >,
): boolean {
  const limits = PLAN_LIMITS[quota.planTier];
  const checks: Array<{ used: number; limit: number }> = [
    { used: quota.linksUsed, limit: limits.links },
    { used: quota.documentsUsed, limit: limits.documents },
    { used: quota.dataroomsUsed, limit: limits.datarooms },
    { used: quota.aiCreditsUsed, limit: limits.aiCredits },
  ];

  for (const item of checks) {
    if (item.limit === UNLIMITED_QUOTA) {
      continue;
    }
    if (item.limit === 0) {
      if (item.used > 0) {
        return true;
      }
      continue;
    }
    if (item.used >= item.limit) {
      return true;
    }
  }

  return false;
}
