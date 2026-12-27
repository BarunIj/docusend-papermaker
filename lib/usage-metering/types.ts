export type PlanTier = "FREE" | "PRO" | "AGENCY";

export type BillingProvider = "RAZORPAY" | "LEMON_SQUEEZY" | "PADDLE";

export type UsageMetric = "links" | "documents" | "datarooms" | "aiCredits";

export interface PlanLimits {
  links: number;
  documents: number;
  datarooms: number;
  aiCredits: number;
}

export interface TeamPlanQuotaRecord {
  id: string;
  teamId: string;
  planTier: PlanTier;
  billingProvider: BillingProvider | null;
  externalSubId: string | null;
  linksUsed: number;
  documentsUsed: number;
  dataroomsUsed: number;
  aiCreditsUsed: number;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface UsageMeterEventRecord {
  id: string;
  teamId: string;
  metric: UsageMetric;
  delta: number;
  idempotencyKey: string;
  actorUserId: string | null;
  createdAt: Date;
}

export interface BillingWebhookReceiptRecord {
  id: string;
  provider: BillingProvider;
  externalEventId: string;
  teamId: string;
  eventType: string;
  planTierApplied: PlanTier | null;
  processedAt: Date;
}

export interface UsageSummary {
  teamId: string;
  planTier: PlanTier;
  billingProvider: BillingProvider | null;
  externalSubId: string | null;
  usage: {
    links: number;
    documents: number;
    datarooms: number;
    aiCredits: number;
  };
  limits: PlanLimits;
  upgradeNeeded: boolean;
  version: number;
}

export interface FirstLinkOnboardingInput {
  documentId?: string;
  documentTitle: string;
  fileName?: string;
  fileSizeBytes: number;
  idempotencyKey?: string;
}

export interface FirstLinkOnboardingResult {
  teamId: string;
  linkSlug: string;
  shareUrl: string;
  documentTitle: string;
  fileName: string;
  fileSizeBytes: number;
  quota: TeamPlanQuotaRecord;
  events: UsageMeterEventRecord[];
  timing: {
    startedAt: string;
    completedAt: string;
    elapsedMs: number;
    targetMs: number;
    withinTarget: boolean;
  };
}

export interface ParsedWebhookEvent {
  provider: BillingProvider;
  externalEventId: string;
  teamId: string;
  eventType: string;
  planTierApplied: PlanTier | null;
  externalSubId: string | null;
}

export interface BillingWebhookResult {
  status: "processed" | "duplicate";
  provider: BillingProvider;
  externalEventId: string;
  teamId: string;
  eventType: string;
  planTierApplied: PlanTier | null;
  deduplicated: boolean;
  quota?: TeamPlanQuotaRecord;
}

export type HeaderBag = Headers | Record<string, string | string[] | undefined>;

export class UsageMeteringError extends Error {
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
    this.name = "UsageMeteringError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.details = details;
  }
}

export function isPlanTier(value: unknown): value is PlanTier {
  return value === "FREE" || value === "PRO" || value === "AGENCY";
}

export function isBillingProvider(value: unknown): value is BillingProvider {
  return (
    value === "RAZORPAY" || value === "LEMON_SQUEEZY" || value === "PADDLE"
  );
}

export function normalizeBillingProvider(raw: string): BillingProvider | null {
  const normalized = raw.trim().toUpperCase().split("-").join("_");
  if (normalized === "RAZORPAY") {
    return "RAZORPAY";
  }
  if (normalized === "LEMON_SQUEEZY" || normalized === "LEMONSQUEEZY") {
    return "LEMON_SQUEEZY";
  }
  if (normalized === "PADDLE") {
    return "PADDLE";
  }
  return null;
}
