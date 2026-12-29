export const DEFAULT_SKU_CODE = "DEAL_PASS_90D_249" as const;
export const DEFAULT_PRICE_CENTS = 24900 as const;
export const DEFAULT_CURRENCY = "USD" as const;
export const PASS_DURATION_DAYS = 90 as const;
export const PASS_DURATION_MS = PASS_DURATION_DAYS * 24 * 60 * 60 * 1000;
export const ANNUAL_PLAN_PRICE_CENTS = 99000 as const;

export const DEAL_PASS_SIGNING_SECRET_KEYS = [
  "DEAL_PASS_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
] as const;

export type DealPassStatus =
  "ACTIVE" | "EXPIRED" | "UPGRADED_TO_ANNUAL" | "CANCELLED";

export type DealPassEventType =
  | "PASS_CREATED"
  | "USAGE_RECORDED"
  | "WEBHOOK_VERIFIED"
  | "UPGRADE_TO_ANNUAL"
  | "PASS_CANCELLED"
  | "INVOICE_REF_UPDATED";

export interface DealPassSubscriptionRecord {
  id: string;
  teamId: string;
  dealId: string;
  skuCode: string;
  priceCents: number;
  currency: string;
  status: string;
  startsAt: Date;
  expiresAt: Date;
  annualUpgradeCreditCents: number;
  upgradedToAnnualAt: Date | null;
  invoiceProviderRef: string | null;
  webhookSignatureHex: string;
  idempotencyKey: string | null;
  version: number;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface DealPassUsageEventRecord {
  id: string;
  teamId: string;
  passId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: Record<string, unknown>;
  createdAt: Date;
}

export interface CreateDealPassData {
  teamId: string;
  dealId: string;
  skuCode: string;
  priceCents: number;
  currency: string;
  status: string;
  startsAt: Date;
  expiresAt: Date;
  annualUpgradeCreditCents: number;
  invoiceProviderRef: string | null;
  webhookSignatureHex: string;
  idempotencyKey: string | null;
}

export interface CreateUsageEventData {
  teamId: string;
  passId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: Record<string, unknown>;
}

export interface UpdateDealPassData {
  status?: string;
  annualUpgradeCreditCents?: number;
  upgradedToAnnualAt?: Date | null;
  invoiceProviderRef?: string | null;
  webhookSignatureHex?: string;
  deletedAt?: Date | null;
}

export interface DealPassRepository {
  listPassesByTeam(teamId: string): Promise<DealPassSubscriptionRecord[]>;
  listUsageEventsByTeam(
    teamId: string,
    limit?: number,
  ): Promise<DealPassUsageEventRecord[]>;
  findPassById(
    teamId: string,
    id: string,
  ): Promise<DealPassSubscriptionRecord | null>;
  findPassByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DealPassSubscriptionRecord | null>;
  findUsageEventByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DealPassUsageEventRecord | null>;
  createPassWithEvent(
    passData: CreateDealPassData,
    eventData: Omit<CreateUsageEventData, "passId">,
  ): Promise<{
    pass: DealPassSubscriptionRecord;
    event: DealPassUsageEventRecord;
  }>;
  createUsageEvent(
    eventData: CreateUsageEventData,
  ): Promise<DealPassUsageEventRecord>;
  updatePassOptimistic(
    teamId: string,
    id: string,
    expectedVersion: number,
    data: UpdateDealPassData,
    eventData?: Omit<CreateUsageEventData, "passId">,
  ): Promise<{
    pass: DealPassSubscriptionRecord;
    event: DealPassUsageEventRecord | null;
  } | null>;
  deletePassCascade(teamId: string, id: string): Promise<boolean>;
}

export interface CreateDealPassInput {
  dealId: string;
  invoiceProviderRef?: string | null;
  idempotencyKey?: string;
  metadata?: Record<string, unknown>;
}

export interface RecordUsageInput {
  passId: string;
  eventType?: "USAGE_RECORDED" | "WEBHOOK_VERIFIED";
  units?: number;
  idempotencyKey: string;
  metadata?: Record<string, unknown>;
  webhookPayload?: string;
  webhookSignatureHex?: string;
}

export type UpdateDealPassInput =
  | {
      action: "UPGRADE_TO_ANNUAL";
      passId: string;
      version: number;
      annualPlanPriceCents?: number;
      idempotencyKey: string;
      metadata?: Record<string, unknown>;
    }
  | {
      action: "CANCEL";
      passId: string;
      version: number;
      idempotencyKey: string;
      metadata?: Record<string, unknown>;
    }
  | {
      action: "UPDATE_INVOICE_REF";
      passId: string;
      version: number;
      invoiceProviderRef: string;
      idempotencyKey: string;
      metadata?: Record<string, unknown>;
    }
  | {
      action: "VERIFY_WEBHOOK";
      passId: string;
      version: number;
      webhookPayload: string;
      webhookSignatureHex: string;
      idempotencyKey: string;
      metadata?: Record<string, unknown>;
    };

export interface DealPassSummary {
  activePasses: number;
  upgradedPasses: number;
  cancelledPasses: number;
  expiredPasses: number;
  totalPriceCents: number;
  totalAvailableCreditCents: number;
  totalUsageUnits: number;
}

export interface DealPassStatusResponse {
  teamId: string;
  degraded: boolean;
  circuitState: "CLOSED" | "OPEN" | "HALF_OPEN";
  summary: DealPassSummary;
  passes: DealPassSubscriptionRecord[];
  usageEvents: DealPassUsageEventRecord[];
}

export class DealPassError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;

  constructor(httpStatus: number, code: string, message: string) {
    super(message);
    this.name = "DealPassError";
    this.httpStatus = httpStatus;
    this.code = code;
  }
}

export class EnvConfigError extends DealPassError {
  constructor(message: string) {
    super(500, "ENV_CONFIG_ERROR", message);
    this.name = "EnvConfigError";
  }
}
