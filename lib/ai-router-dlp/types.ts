export type AiTraceStatus = "COMPLETED" | "DEGRADED" | "BLOCKED" | "ARCHIVED";

export type DlpCategory = "EMAIL" | "SSN" | "CREDIT_CARD" | "API_KEY";

export interface DlpRedactionFinding {
  category: DlpCategory;
  count: number;
  placeholder: string;
}

export interface DlpScanResult {
  redactedText: string;
  redactionCount: number;
  findings: DlpRedactionFinding[];
  categoriesTriggered: DlpCategory[];
}

export interface ModelCandidate {
  id: string;
  provider: string;
  qualityScore: number; // 0..1 higher is better
  costPer1kTokensMicros: number; // lower is better
  baselineLatencyMs: number; // lower is better
  maxTokens: number;
  supportsDegradedMode?: boolean;
}

export interface ParetoWeights {
  quality: number;
  cost: number;
  latency: number;
}

export interface ParetoSelectionResult {
  selectedModel: ModelCandidate;
  paretoScore: number;
  frontierModelIds: string[];
  excludedCooledDownModels: string[];
  degradedMode: boolean;
}

export interface AiRoutingTracePayload {
  redactedPrompt: string;
  dlpFindings: DlpRedactionFinding[];
  frontierModelIds: string[];
  excludedCooledDownModels: string[];
  degradedMode: boolean;
  weights: ParetoWeights;
  notes?: string;
  metadata?: Record<string, string | number | boolean>;
}

export interface AiRoutingTraceRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  selectedModel: string;
  paretoScore: number;
  dlpRedactionCount: number;
  promptTokens: number;
  completionTokens: number;
  estimatedCostMicros: number;
  serverLatencyMs: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: AiRoutingTracePayload | Record<string, unknown>;
  createdByUserId: string;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AiTenantBudgetLedgerRecord {
  id: string;
  teamId: string;
  tokenQuota: number;
  tokensConsumed: number;
  costMicrosConsumed: number;
  version: number;
  auditChecksum: string;
  updatedAt: Date;
}

export interface RequestActor {
  userId: string;
  teamId: string;
  role: "ADMIN" | "MEMBER" | "VIEWER";
}

export const CLOUDEVENT_TYPE_R38_AI_ROUTER_DLP =
  "com.signet.r35.r38_unified_ai_router_dlp_guardrails.v1" as const;

export interface CloudEventEnvelope<T = Record<string, unknown>> {
  specversion: "1.0";
  id: string;
  source: string;
  type: typeof CLOUDEVENT_TYPE_R38_AI_ROUTER_DLP;
  subject: string;
  time: string;
  datacontenttype: "application/json";
  data: T;
}

export type AiRouterDlpErrorCode =
  | "VALIDATION_ERROR"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "VERSION_CONFLICT"
  | "TOKEN_BUDGET_EXHAUSTED"
  | "RATE_LIMIT_EXCEEDED"
  | "ALL_MODELS_IN_COOLDOWN"
  | "CIRCUIT_BREAKER_OPEN"
  | "MISSING_SIGNING_SECRET"
  | "INTERNAL_ERROR";

export class AiRouterDlpError extends Error {
  public readonly code: AiRouterDlpErrorCode;
  public readonly status: number;
  public readonly details?: unknown;

  constructor(
    code: AiRouterDlpErrorCode,
    status: number,
    message: string,
    details?: unknown,
  ) {
    super(message);
    this.name = "AiRouterDlpError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export interface CircuitBreakerSnapshot {
  state: "CLOSED" | "OPEN" | "HALF_OPEN";
  consecutiveFailures: number;
  openedAtMs: number | null;
}

export interface CreateTraceWithBudgetParams {
  teamId: string;
  idempotencyKey: string;
  selectedModel: string;
  paretoScore: number;
  dlpRedactionCount: number;
  promptTokens: number;
  completionTokens: number;
  estimatedCostMicros: number;
  serverLatencyMs: number;
  status: AiTraceStatus;
  traceAuditChecksum: string;
  payloadJson: AiRoutingTracePayload;
  createdByUserId: string;
  defaultTokenQuota: number;
  computeLedgerChecksum: (ledger: {
    teamId: string;
    tokenQuota: number;
    tokensConsumed: number;
    costMicrosConsumed: number;
    version: number;
  }) => string;
}

export interface UpdateTraceOptimisticParams {
  teamId: string;
  id: string;
  expectedVersion: number;
  status?: AiTraceStatus;
  notes?: string;
  computeTraceChecksum: (trace: {
    teamId: string;
    idempotencyKey: string;
    selectedModel: string;
    paretoScore: number;
    dlpRedactionCount: number;
    promptTokens: number;
    completionTokens: number;
    estimatedCostMicros: number;
    serverLatencyMs: number;
    status: string;
    version: number;
    payloadJson: unknown;
  }) => string;
}

export interface AiRoutingTraceDelegateLike {
  findFirst(
    args: Record<string, unknown>,
  ): Promise<AiRoutingTraceRecord | null>;
  findUnique(
    args: Record<string, unknown>,
  ): Promise<AiRoutingTraceRecord | null>;
  findMany(args: Record<string, unknown>): Promise<AiRoutingTraceRecord[]>;
  create(args: Record<string, unknown>): Promise<AiRoutingTraceRecord>;
  update(args: Record<string, unknown>): Promise<AiRoutingTraceRecord>;
  updateMany(args: Record<string, unknown>): Promise<{ count: number }>;
}

export interface AiTenantBudgetLedgerDelegateLike {
  findUnique(
    args: Record<string, unknown>,
  ): Promise<AiTenantBudgetLedgerRecord | null>;
  create(args: Record<string, unknown>): Promise<AiTenantBudgetLedgerRecord>;
  update(args: Record<string, unknown>): Promise<AiTenantBudgetLedgerRecord>;
  updateMany(args: Record<string, unknown>): Promise<{ count: number }>;
  upsert(args: Record<string, unknown>): Promise<AiTenantBudgetLedgerRecord>;
}

export interface AiRouterDlpPrismaClientLike {
  aiRoutingTrace: AiRoutingTraceDelegateLike;
  aiTenantBudgetLedger: AiTenantBudgetLedgerDelegateLike;
  $transaction?: <T>(
    fn: (tx: AiRouterDlpPrismaClientLike) => Promise<T>,
  ) => Promise<T>;
}
