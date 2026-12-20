export const BILLING_ENTITLEMENTS_FEATURE_ID = "R35-F20" as const;

export const BILLING_ENTITLEMENTS_EVENT_TYPE =
  "com.signet.r35.stripe_usage_metering_self_serve_billing.v1" as const;

export const BILLING_ENTITLEMENTS_EVENT_SOURCE =
  "/api/v2/docusend_papermaker/billing-entitlements" as const;

export const BILLING_ENTITLEMENT_STATUSES = [
  "ACTIVE",
  "PAST_DUE",
  "SUSPENDED",
  "DEGRADED",
] as const;

export type BillingEntitlementStatus =
  (typeof BILLING_ENTITLEMENT_STATUSES)[number];

export const BILLING_PLAN_TIERS = [
  "free",
  "starter",
  "pro",
  "business",
  "enterprise",
] as const;

export type BillingPlanTier = (typeof BILLING_PLAN_TIERS)[number];

export type BillingEntitlementPayload = Record<string, unknown>;

export interface BillingEntitlementRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  planTier: string;
  meterKey: string;
  quotaLimit: number;
  usedUnits: number;
  periodStart: string;
  periodEnd: string;
  status: BillingEntitlementStatus;
  version: number;
  auditChecksum: string;
  payloadJson: BillingEntitlementPayload;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface UsageAggregationSummary {
  meterKey: string;
  totalQuotaLimit: number;
  totalUsedUnits: number;
  remainingUnits: number;
  overageUnits: number;
  utilizationPct: number;
  isOverQuota: boolean;
  activeCount: number;
  entitlementCount: number;
}

export type EntitlementCheckReason =
  | "WITHIN_QUOTA"
  | "OVERAGE_ALLOWED"
  | "QUOTA_EXCEEDED"
  | "STATUS_BLOCKED"
  | "OUTSIDE_BILLING_PERIOD"
  | "NO_ENTITLEMENT";

export interface EntitlementCheckResult {
  allowed: boolean;
  reason: EntitlementCheckReason;
  meterKey: string;
  requestedUnits: number;
  projectedUsedUnits: number;
  quotaLimit: number;
  remainingUnits: number;
  overageUnits: number;
  status: BillingEntitlementStatus | null;
}

export interface CreateBillingEntitlementInput {
  teamId: string;
  idempotencyKey: string;
  planTier?: string;
  meterKey: string;
  quotaLimit?: number;
  usedUnits?: number;
  periodStart: string;
  periodEnd: string;
  status?: BillingEntitlementStatus;
  payloadJson?: BillingEntitlementPayload;
  createdByUserId: string;
}

export interface UpdateBillingEntitlementInput {
  id: string;
  teamId: string;
  expectedVersion: number;
  planTier?: string;
  quotaLimit?: number;
  usedUnits?: number;
  incrementUnits?: number;
  periodStart?: string;
  periodEnd?: string;
  status?: BillingEntitlementStatus;
  payloadJson?: BillingEntitlementPayload;
  updatedByUserId: string;
}

export interface ListBillingEntitlementsQuery {
  teamId: string;
  meterKey?: string;
  status?: BillingEntitlementStatus;
  planTier?: string;
  windowStart?: string;
  windowEnd?: string;
  limit?: number;
  offset?: number;
}

export interface DeleteBillingEntitlementInput {
  id: string;
  teamId: string;
  expectedVersion?: number;
  deletedByUserId: string;
}

export interface BillingEntitlementsListResult {
  items: BillingEntitlementRecord[];
  total: number;
  aggregates: UsageAggregationSummary[];
  degraded?: boolean;
}

export type BillingEntitlementEventAction =
  "created" | "updated" | "usage_recorded" | "deleted";

export interface BillingEntitlementEventData {
  featureId: typeof BILLING_ENTITLEMENTS_FEATURE_ID;
  action: BillingEntitlementEventAction;
  actorUserId: string;
  teamId: string;
  entitlementId: string;
  meterKey: string;
  planTier: string;
  quotaLimit: number;
  usedUnits: number;
  overageUnits: number;
  status: BillingEntitlementStatus;
  version: number;
  auditChecksum: string;
}

export class BillingEntitlementServiceError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "BillingEntitlementServiceError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.details = details;
  }
}
