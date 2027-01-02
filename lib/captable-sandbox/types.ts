export type CapTableSandboxStatus = "ACTIVE" | "ARCHIVED" | "DELETED";

export interface SliderBounds {
  preMoneyValuationUsd: { min: number; max: number };
  newInvestmentUsd: { min: number; max: number };
  optionPoolPct: { min: number; max: number };
  revenueGrowthPct: { min: number; max: number };
  grossMarginPct: { min: number; max: number };
}

export const DEFAULT_SLIDER_BOUNDS: SliderBounds = {
  preMoneyValuationUsd: { min: 500_000, max: 5_000_000_000 },
  newInvestmentUsd: { min: 50_000, max: 1_000_000_000 },
  optionPoolPct: { min: 0, max: 35 },
  revenueGrowthPct: { min: -50, max: 300 },
  grossMarginPct: { min: 0, max: 100 },
};

export interface CapTableScenarioInputs {
  preMoneyValuationUsd: number;
  newInvestmentUsd: number;
  optionPoolPct: number;
  revenueGrowthPct: number;
  grossMarginPct: number;
  baseArrUsd?: number;
}

export interface ArrProjectionYear {
  year: 1 | 2 | 3;
  arrUsd: number;
  grossProfitUsd: number;
}

export interface CapTableScenarioOutput {
  postMoneyValuationUsd: number;
  investorOwnershipPct: number;
  optionPoolPct: number;
  optionPoolDilutionPct: number;
  existingHoldersOwnershipPct: number;
  baseArrUsd: number;
  projections: ArrProjectionYear[];
  allowRawSheetExport: false;
  computedAt: string;
}

export interface CapTableSandboxModelRecord {
  id: string;
  teamId: string;
  dataroomId: string;
  name: string;
  status: CapTableSandboxStatus | string;
  preMoneyValuationUsd: number;
  newInvestmentUsd: number;
  optionPoolPct: number;
  revenueGrowthPct: number;
  grossMarginPct: number;
  boundsJson: SliderBounds | Record<string, unknown>;
  scenarioOutputJson: CapTableScenarioOutput | Record<string, unknown>;
  goldenCellParityHash: string;
  allowRawSheetExport: boolean;
  idempotencyKey: string | null;
  version: number;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CapTableSandboxUsageEventRecord {
  id: string;
  teamId: string;
  modelId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: Record<string, unknown>;
  createdAt: Date;
}

export interface CreateSandboxModelInput {
  teamId: string;
  actorId: string;
  dataroomId: string;
  name: string;
  preMoneyValuationUsd: number;
  newInvestmentUsd: number;
  optionPoolPct: number;
  revenueGrowthPct?: number;
  grossMarginPct?: number;
  baseArrUsd?: number;
  bounds?: Partial<SliderBounds>;
  allowRawSheetExport?: boolean;
  idempotencyKey: string;
}

export interface UpdateSandboxModelInput {
  teamId: string;
  actorId: string;
  id: string;
  expectedVersion: number;
  name?: string;
  status?: CapTableSandboxStatus;
  preMoneyValuationUsd?: number;
  newInvestmentUsd?: number;
  optionPoolPct?: number;
  revenueGrowthPct?: number;
  grossMarginPct?: number;
  baseArrUsd?: number;
  bounds?: Partial<SliderBounds>;
  allowRawSheetExport?: boolean;
  idempotencyKey?: string;
}

export interface SimulateScenarioInput {
  teamId: string;
  actorId: string;
  id: string;
  preMoneyValuationUsd?: number;
  newInvestmentUsd?: number;
  optionPoolPct?: number;
  revenueGrowthPct?: number;
  grossMarginPct?: number;
  baseArrUsd?: number;
  requestRawSheetExport?: boolean;
  idempotencyKey?: string;
}

export interface GoldenCellParityResult {
  valid: boolean;
  expectedHash: string;
  computedHash: string;
}

export interface CapTableSandboxModelView {
  model: CapTableSandboxModelRecord;
  goldenCellParity: GoldenCellParityResult;
  degraded: boolean;
  replayed?: boolean;
}

export class CapTableSandboxError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly retryAfterSec?: number;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    retryAfterSec?: number,
  ) {
    super(message);
    this.name = "CapTableSandboxError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}
