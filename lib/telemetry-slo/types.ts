export type TelemetrySloStatus =
  | "HEALTHY"
  | "BUDGET_WARNING"
  | "SLO_BREACHED"
  | "ARCHIVED";

export interface TelemetryTraceSample {
  traceId: string;
  latencyMs: number;
  isError: boolean;
  units?: number;
}

export interface TelemetrySloWindowRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  serviceName: string;
  windowMinutes: number;
  totalTraces: number;
  sampledTraces: number;
  errorTraces: number;
  highLatencyCnt: number;
  p95LatencyMs: number;
  sloTargetPct: number;
  errorBudgetPct: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export class TelemetrySloError extends Error {
  constructor(
    public readonly httpStatus: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
    public readonly retryAfterSec?: number,
  ) {
    super(message);
    this.name = "TelemetrySloError";
  }
}
