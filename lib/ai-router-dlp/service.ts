import { randomUUID } from "node:crypto";
import { computeAuditChecksum } from "./crypto";
import { AiRouterDlpRepository, ListTracesOptions } from "./repository";
import {
  RoutingRequestInput,
  TraceDeleteInput,
  TracePatchInput,
} from "./schema";
import {
  AiRouterDlpError,
  AiRoutingTracePayload,
  AiRoutingTraceRecord,
  AiTenantBudgetLedgerRecord,
  AiTraceStatus,
  CircuitBreakerSnapshot,
  CLOUDEVENT_TYPE_R38_AI_ROUTER_DLP,
  CloudEventEnvelope,
  DlpCategory,
  DlpRedactionFinding,
  DlpScanResult,
  ModelCandidate,
  ParetoSelectionResult,
  ParetoWeights,
  RequestActor,
} from "./types";

export const DEFAULT_MODEL_CATALOG: readonly ModelCandidate[] = [
  {
    id: "gemini-2.5-flash",
    provider: "google",
    qualityScore: 0.88,
    costPer1kTokensMicros: 350,
    baselineLatencyMs: 220,
    maxTokens: 1_000_000,
    supportsDegradedMode: true,
  },
  {
    id: "gemini-2.5-pro",
    provider: "google",
    qualityScore: 0.96,
    costPer1kTokensMicros: 2500,
    baselineLatencyMs: 680,
    maxTokens: 2_000_000,
    supportsDegradedMode: false,
  },
  {
    id: "gpt-4.1-mini",
    provider: "openai",
    qualityScore: 0.85,
    costPer1kTokensMicros: 400,
    baselineLatencyMs: 290,
    maxTokens: 128_000,
    supportsDegradedMode: true,
  },
  {
    id: "claude-3.7-sonnet",
    provider: "anthropic",
    qualityScore: 0.95,
    costPer1kTokensMicros: 3000,
    baselineLatencyMs: 740,
    maxTokens: 200_000,
    supportsDegradedMode: false,
  },
];

const API_KEY_REGEX =
  /\b(?:sk_live_[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16})\b/g;
const EMAIL_REGEX = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const SSN_REGEX = /\b\d{3}-\d{2}-\d{4}\b/g;
const CREDIT_CARD_CANDIDATE_REGEX = /\b(?:\d[ -]?){13,19}\b/g;

function passesLuhn(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19) {
    return false;
  }
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = digits.charCodeAt(i) - 48;
    if (digit < 0 || digit > 9) return false;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

/**
 * Redacts API keys (sk_live_, ghp_, AKIA), emails, SSNs, and credit card numbers.
 * Never returns or persists raw PII values in findings.
 */
export function redactSensitiveContent(input: string): DlpScanResult {
  let redacted = input;
  const counts: Record<DlpCategory, number> = {
    API_KEY: 0,
    EMAIL: 0,
    SSN: 0,
    CREDIT_CARD: 0,
  };

  redacted = redacted.replace(API_KEY_REGEX, () => {
    counts.API_KEY += 1;
    return "[REDACTED:API_KEY]";
  });

  redacted = redacted.replace(EMAIL_REGEX, () => {
    counts.EMAIL += 1;
    return "[REDACTED:EMAIL]";
  });

  redacted = redacted.replace(SSN_REGEX, () => {
    counts.SSN += 1;
    return "[REDACTED:SSN]";
  });

  redacted = redacted.replace(CREDIT_CARD_CANDIDATE_REGEX, (match) => {
    const digitsOnly = match.replace(/[^0-9]/g, "");
    if (passesLuhn(digitsOnly)) {
      counts.CREDIT_CARD += 1;
      return "[REDACTED:CREDIT_CARD]";
    }
    return match;
  });

  const findings: DlpRedactionFinding[] = [];
  const categoriesTriggered: DlpCategory[] = [];
  const orderedCategories: DlpCategory[] = [
    "API_KEY",
    "EMAIL",
    "SSN",
    "CREDIT_CARD",
  ];

  for (const category of orderedCategories) {
    if (counts[category] > 0) {
      categoriesTriggered.push(category);
      findings.push({
        category,
        count: counts[category],
        placeholder: `[REDACTED:${category}]`,
      });
    }
  }

  const redactionCount =
    counts.API_KEY + counts.EMAIL + counts.SSN + counts.CREDIT_CARD;

  return {
    redactedText: redacted,
    redactionCount,
    findings,
    categoriesTriggered,
  };
}

function dominates(a: ModelCandidate, b: ModelCandidate): boolean {
  const noWorse =
    a.qualityScore >= b.qualityScore &&
    a.costPer1kTokensMicros <= b.costPer1kTokensMicros &&
    a.baselineLatencyMs <= b.baselineLatencyMs;
  const strictlyBetter =
    a.qualityScore > b.qualityScore ||
    a.costPer1kTokensMicros < b.costPer1kTokensMicros ||
    a.baselineLatencyMs < b.baselineLatencyMs;
  return noWorse && strictlyBetter;
}

/**
 * Selects a Pareto-optimal model from the catalog.
 * STRICTLY filters out ALL cooled-down models even when degradedMode=true.
 * Throws 503 ALL_MODELS_IN_COOLDOWN when zero non-cooled-down models remain.
 */
export function selectParetoOptimalModel(params: {
  catalog: readonly ModelCandidate[];
  cooledDownModelIds: Iterable<string>;
  weights?: ParetoWeights;
  degradedMode?: boolean;
  maxCostMicros?: number;
  totalTokens?: number;
}): ParetoSelectionResult {
  const degradedMode = params.degradedMode ?? false;
  const cooledDownSet = new Set<string>(params.cooledDownModelIds);
  const excludedCooledDownModels: string[] = [];

  const availableAfterCooldown = params.catalog.filter((model) => {
    if (cooledDownSet.has(model.id)) {
      excludedCooledDownModels.push(model.id);
      return false;
    }
    return true;
  });

  if (availableAfterCooldown.length === 0) {
    throw new AiRouterDlpError(
      "ALL_MODELS_IN_COOLDOWN",
      503,
      "All AI models are currently in cooldown; routing is temporarily unavailable",
      { excludedCooledDownModels },
    );
  }

  // In degraded mode, prefer lightweight/degraded-capable non-cooled-down models if any exist,
  // but NEVER re-admit cooled-down models.
  let candidates = availableAfterCooldown;
  if (degradedMode) {
    const degradedCapable = availableAfterCooldown.filter(
      (m) => m.supportsDegradedMode,
    );
    if (degradedCapable.length > 0) {
      candidates = degradedCapable;
    }
  }

  if (
    params.maxCostMicros !== undefined &&
    params.totalTokens !== undefined &&
    params.totalTokens > 0
  ) {
    const budgetFitting = candidates.filter((m) => {
      const estCost = Math.ceil(
        (params.totalTokens! / 1000) * m.costPer1kTokensMicros,
      );
      return estCost <= params.maxCostMicros!;
    });
    if (budgetFitting.length > 0) {
      candidates = budgetFitting;
    }
  }

  const frontier = candidates.filter(
    (candidate) =>
      !candidates.some(
        (other) => other.id !== candidate.id && dominates(other, candidate),
      ),
  );

  const effectiveFrontier = frontier.length > 0 ? frontier : candidates;

  const rawWeights: ParetoWeights = params.weights ?? {
    quality: degradedMode ? 0.2 : 0.5,
    cost: degradedMode ? 0.45 : 0.3,
    latency: degradedMode ? 0.35 : 0.2,
  };
  const weightSum = rawWeights.quality + rawWeights.cost + rawWeights.latency;
  const wq = rawWeights.quality / weightSum;
  const wc = rawWeights.cost / weightSum;
  const wl = rawWeights.latency / weightSum;

  const maxQuality = Math.max(...effectiveFrontier.map((m) => m.qualityScore));
  const minQuality = Math.min(...effectiveFrontier.map((m) => m.qualityScore));
  const maxCost = Math.max(
    ...effectiveFrontier.map((m) => m.costPer1kTokensMicros),
  );
  const minCost = Math.min(
    ...effectiveFrontier.map((m) => m.costPer1kTokensMicros),
  );
  const maxLat = Math.max(...effectiveFrontier.map((m) => m.baselineLatencyMs));
  const minLat = Math.min(...effectiveFrontier.map((m) => m.baselineLatencyMs));

  let bestModel = effectiveFrontier[0];
  let bestScore = -1;

  for (const model of effectiveFrontier) {
    const normQuality =
      maxQuality === minQuality
        ? 1
        : (model.qualityScore - minQuality) / (maxQuality - minQuality);
    const normCost =
      maxCost === minCost
        ? 1
        : (maxCost - model.costPer1kTokensMicros) / (maxCost - minCost);
    const normLatency =
      maxLat === minLat
        ? 1
        : (maxLat - model.baselineLatencyMs) / (maxLat - minLat);

    const score = Number(
      (wq * normQuality + wc * normCost + wl * normLatency).toFixed(4),
    );
    if (score > bestScore) {
      bestScore = score;
      bestModel = model;
    }
  }

  return {
    selectedModel: bestModel,
    paretoScore: Math.max(0, Math.min(1, bestScore)),
    frontierModelIds: effectiveFrontier.map((m) => m.id),
    excludedCooledDownModels,
    degradedMode,
  };
}

export class TenantTokenBucketLimiter {
  private readonly buckets = new Map<
    string,
    { tokens: number; lastRefillMs: number }
  >();
  private readonly capacity: number;
  private readonly refillPerSecond: number;

  constructor(options?: { capacity?: number; refillPerSecond?: number }) {
    this.capacity = options?.capacity ?? 60;
    this.refillPerSecond = options?.refillPerSecond ?? 10;
  }

  consume(teamId: string, cost = 1, nowMs = Date.now()): void {
    const existing = this.buckets.get(teamId) ?? {
      tokens: this.capacity,
      lastRefillMs: nowMs,
    };
    const elapsedSeconds = Math.max(0, (nowMs - existing.lastRefillMs) / 1000);
    const refilled = Math.min(
      this.capacity,
      existing.tokens + elapsedSeconds * this.refillPerSecond,
    );

    if (refilled < cost) {
      this.buckets.set(teamId, { tokens: refilled, lastRefillMs: nowMs });
      throw new AiRouterDlpError(
        "RATE_LIMIT_EXCEEDED",
        429,
        `Rate limit exceeded for team ${teamId}`,
        { teamId, availableTokens: Math.floor(refilled) },
      );
    }

    this.buckets.set(teamId, {
      tokens: refilled - cost,
      lastRefillMs: nowMs,
    });
  }

  reset(teamId?: string): void {
    if (teamId) {
      this.buckets.delete(teamId);
    } else {
      this.buckets.clear();
    }
  }
}

export class TenantCircuitBreaker {
  private readonly states = new Map<string, CircuitBreakerSnapshot>();
  private readonly failureThreshold: number;
  private readonly resetTimeoutMs: number;

  constructor(options?: {
    failureThreshold?: number;
    resetTimeoutMs?: number;
  }) {
    this.failureThreshold = options?.failureThreshold ?? 5;
    this.resetTimeoutMs = options?.resetTimeoutMs ?? 30_000;
  }

  assertClosed(teamId: string, nowMs = Date.now()): void {
    const snapshot = this.states.get(teamId);
    if (!snapshot || snapshot.state === "CLOSED") {
      return;
    }
    if (
      snapshot.state === "OPEN" &&
      snapshot.openedAtMs !== null &&
      nowMs - snapshot.openedAtMs >= this.resetTimeoutMs
    ) {
      this.states.set(teamId, {
        ...snapshot,
        state: "HALF_OPEN",
      });
      return;
    }
    if (snapshot.state === "OPEN") {
      throw new AiRouterDlpError(
        "CIRCUIT_BREAKER_OPEN",
        503,
        `Circuit breaker is open for team ${teamId}`,
        { teamId, openedAtMs: snapshot.openedAtMs },
      );
    }
  }

  recordSuccess(teamId: string): void {
    this.states.set(teamId, {
      state: "CLOSED",
      consecutiveFailures: 0,
      openedAtMs: null,
    });
  }

  recordFailure(teamId: string, nowMs = Date.now()): CircuitBreakerSnapshot {
    const existing = this.states.get(teamId) ?? {
      state: "CLOSED" as const,
      consecutiveFailures: 0,
      openedAtMs: null,
    };
    const consecutiveFailures = existing.consecutiveFailures + 1;
    const shouldOpen = consecutiveFailures >= this.failureThreshold;
    const next: CircuitBreakerSnapshot = {
      state: shouldOpen ? "OPEN" : "CLOSED",
      consecutiveFailures,
      openedAtMs: shouldOpen ? nowMs : null,
    };
    this.states.set(teamId, next);
    return next;
  }

  getState(teamId: string): CircuitBreakerSnapshot {
    return (
      this.states.get(teamId) ?? {
        state: "CLOSED",
        consecutiveFailures: 0,
        openedAtMs: null,
      }
    );
  }
}

export function buildCloudEvent<T extends Record<string, unknown>>(params: {
  subject: string;
  data: T;
  source?: string;
}): CloudEventEnvelope<T> {
  return {
    specversion: "1.0",
    id: randomUUID(),
    source: params.source ?? "/docusend_papermaker/ai-router-dlp",
    type: CLOUDEVENT_TYPE_R38_AI_ROUTER_DLP,
    subject: params.subject,
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    data: params.data,
  };
}

export function estimatePromptTokens(redactedPrompt: string): number {
  return Math.max(1, Math.ceil(redactedPrompt.length / 4));
}

export interface AiRouterDlpServiceOptions {
  repository: AiRouterDlpRepository;
  catalog?: readonly ModelCandidate[];
  defaultTokenQuota?: number;
  rateLimiter?: TenantTokenBucketLimiter;
  circuitBreaker?: TenantCircuitBreaker;
  nowMs?: () => number;
  env?: NodeJS.ProcessEnv;
}

export class AiRouterDlpService {
  private readonly repository: AiRouterDlpRepository;
  private readonly catalog: readonly ModelCandidate[];
  private readonly defaultTokenQuota: number;
  public readonly rateLimiter: TenantTokenBucketLimiter;
  public readonly circuitBreaker: TenantCircuitBreaker;
  private readonly nowMs: () => number;
  private readonly env?: NodeJS.ProcessEnv;
  private readonly modelCooldowns = new Map<string, number>();

  constructor(options: AiRouterDlpServiceOptions) {
    this.repository = options.repository;
    this.catalog = options.catalog ?? DEFAULT_MODEL_CATALOG;
    this.defaultTokenQuota = options.defaultTokenQuota ?? 100_000;
    this.rateLimiter = options.rateLimiter ?? new TenantTokenBucketLimiter();
    this.circuitBreaker = options.circuitBreaker ?? new TenantCircuitBreaker();
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.env = options.env;
  }

  markModelCooldown(modelId: string, durationMs: number): void {
    this.modelCooldowns.set(modelId, this.nowMs() + durationMs);
  }

  clearModelCooldown(modelId: string): void {
    this.modelCooldowns.delete(modelId);
  }

  getActiveCooldownModelIds(): string[] {
    const now = this.nowMs();
    const active: string[] = [];
    for (const [modelId, expiresAt] of this.modelCooldowns.entries()) {
      if (expiresAt > now) {
        active.push(modelId);
      } else {
        this.modelCooldowns.delete(modelId);
      }
    }
    return active;
  }

  private computeLedgerChecksum = (ledger: {
    teamId: string;
    tokenQuota: number;
    tokensConsumed: number;
    costMicrosConsumed: number;
    version: number;
  }): string => {
    return computeAuditChecksum(ledger, { env: this.env });
  };

  private computeTraceChecksum = (trace: {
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
  }): string => {
    return computeAuditChecksum(trace, { env: this.env });
  };

  async listTracesAndLedger(
    actor: RequestActor,
    options?: ListTracesOptions,
  ): Promise<{
    traces: AiRoutingTraceRecord[];
    ledger: AiTenantBudgetLedgerRecord;
    cloudEvent: CloudEventEnvelope;
  }> {
    const initialChecksum = this.computeLedgerChecksum({
      teamId: actor.teamId,
      tokenQuota: this.defaultTokenQuota,
      tokensConsumed: 0,
      costMicrosConsumed: 0,
      version: 1,
    });

    const [traces, ledger] = await Promise.all([
      this.repository.listTraces(actor.teamId, options),
      this.repository.getOrCreateBudgetLedger(
        actor.teamId,
        this.defaultTokenQuota,
        initialChecksum,
      ),
    ]);

    const cloudEvent = buildCloudEvent({
      subject: `team/${actor.teamId}/traces`,
      data: {
        action: "trace.list",
        teamId: actor.teamId,
        traceCount: traces.length,
        tokensConsumed: ledger.tokensConsumed,
        tokenQuota: ledger.tokenQuota,
      },
    });

    return { traces, ledger, cloudEvent };
  }

  async routeAndRecord(
    actor: RequestActor,
    input: RoutingRequestInput,
  ): Promise<{
    trace: AiRoutingTraceRecord;
    ledger: AiTenantBudgetLedgerRecord;
    dlp: DlpScanResult;
    pareto: ParetoSelectionResult | null;
    cloudEvent: CloudEventEnvelope;
    idempotentReplay: boolean;
  }> {
    const startedAtMs = this.nowMs();
    this.rateLimiter.consume(actor.teamId, 1, startedAtMs);
    this.circuitBreaker.assertClosed(actor.teamId, startedAtMs);

    try {
      // Idempotency check BEFORE budget consumption
      const existing = await this.repository.findTraceByIdempotencyKey(
        actor.teamId,
        input.idempotencyKey,
      );
      if (existing) {
        const initialChecksum = this.computeLedgerChecksum({
          teamId: actor.teamId,
          tokenQuota: this.defaultTokenQuota,
          tokensConsumed: 0,
          costMicrosConsumed: 0,
          version: 1,
        });
        const ledger = await this.repository.getOrCreateBudgetLedger(
          actor.teamId,
          this.defaultTokenQuota,
          initialChecksum,
        );
        const existingPayload = existing.payloadJson as AiRoutingTracePayload;
        const dlp: DlpScanResult = {
          redactedText: existingPayload?.redactedPrompt ?? "",
          redactionCount: existing.dlpRedactionCount,
          findings: existingPayload?.dlpFindings ?? [],
          categoriesTriggered: (existingPayload?.dlpFindings ?? []).map(
            (f) => f.category,
          ),
        };
        const cloudEvent = buildCloudEvent({
          subject: `team/${actor.teamId}/trace/${existing.id}`,
          data: {
            action: "trace.replayed",
            teamId: actor.teamId,
            traceId: existing.id,
            selectedModel: existing.selectedModel,
            dlpRedactionCount: existing.dlpRedactionCount,
          },
        });
        this.circuitBreaker.recordSuccess(actor.teamId);
        return {
          trace: existing,
          ledger,
          dlp,
          pareto: null,
          cloudEvent,
          idempotentReplay: true,
        };
      }

      // 1. DLP scan and redact before anything else — raw PII is NEVER persisted
      const dlp = redactSensitiveContent(input.prompt);
      const promptTokens = estimatePromptTokens(dlp.redactedText);
      const completionTokens = input.completionTokensEstimate;
      const totalTokens = promptTokens + completionTokens;

      // 2. Pareto-optimal model routing (strictly excluding ALL cooled-down models even in degradedMode)
      const allCooledDown = new Set<string>([
        ...this.getActiveCooldownModelIds(),
        ...(input.cooledDownModels ?? []),
      ]);
      const weights: ParetoWeights = input.weights ?? {
        quality: input.degradedMode ? 0.2 : 0.5,
        cost: input.degradedMode ? 0.45 : 0.3,
        latency: input.degradedMode ? 0.35 : 0.2,
      };
      const pareto = selectParetoOptimalModel({
        catalog: this.catalog,
        cooledDownModelIds: allCooledDown,
        weights,
        degradedMode: input.degradedMode,
        maxCostMicros: input.maxCostMicros,
        totalTokens,
      });

      const estimatedCostMicros = Math.max(
        1,
        Math.ceil(
          (totalTokens / 1000) * pareto.selectedModel.costPer1kTokensMicros,
        ),
      );

      // 3. Server-measured latency — strictly ignores input.clientReportedLatencyMs
      const serverLatencyMs = Math.max(
        1,
        Math.round(this.nowMs() - startedAtMs),
      );

      const status: AiTraceStatus = input.degradedMode
        ? "DEGRADED"
        : "COMPLETED";

      const payloadJson: AiRoutingTracePayload = {
        redactedPrompt: dlp.redactedText,
        dlpFindings: dlp.findings,
        frontierModelIds: pareto.frontierModelIds,
        excludedCooledDownModels: pareto.excludedCooledDownModels,
        degradedMode: pareto.degradedMode,
        weights,
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
      };

      const traceAuditChecksum = this.computeTraceChecksum({
        teamId: actor.teamId,
        idempotencyKey: input.idempotencyKey,
        selectedModel: pareto.selectedModel.id,
        paretoScore: pareto.paretoScore,
        dlpRedactionCount: dlp.redactionCount,
        promptTokens,
        completionTokens,
        estimatedCostMicros,
        serverLatencyMs,
        status,
        version: 1,
        payloadJson,
      });

      const { trace, ledger } =
        await this.repository.createTraceAndConsumeBudget({
          teamId: actor.teamId,
          idempotencyKey: input.idempotencyKey,
          selectedModel: pareto.selectedModel.id,
          paretoScore: pareto.paretoScore,
          dlpRedactionCount: dlp.redactionCount,
          promptTokens,
          completionTokens,
          estimatedCostMicros,
          serverLatencyMs,
          status,
          traceAuditChecksum,
          payloadJson,
          createdByUserId: actor.userId,
          defaultTokenQuota: this.defaultTokenQuota,
          computeLedgerChecksum: this.computeLedgerChecksum,
        });

      this.circuitBreaker.recordSuccess(actor.teamId);

      const cloudEvent = buildCloudEvent({
        subject: `team/${actor.teamId}/trace/${trace.id}`,
        data: {
          action: "trace.created",
          teamId: actor.teamId,
          traceId: trace.id,
          selectedModel: trace.selectedModel,
          paretoScore: trace.paretoScore,
          dlpRedactionCount: trace.dlpRedactionCount,
          dlpCategories: dlp.categoriesTriggered,
          serverLatencyMs: trace.serverLatencyMs,
          tokensConsumed: ledger.tokensConsumed,
          tokenQuota: ledger.tokenQuota,
        },
      });

      return {
        trace,
        ledger,
        dlp,
        pareto,
        cloudEvent,
        idempotentReplay: false,
      };
    } catch (error) {
      if (!(error instanceof AiRouterDlpError) || error.status >= 500) {
        this.circuitBreaker.recordFailure(actor.teamId, this.nowMs());
      }
      throw error;
    }
  }

  async patchTraceOrBudget(
    actor: RequestActor,
    input: TracePatchInput,
  ): Promise<{
    trace?: AiRoutingTraceRecord;
    ledger?: AiTenantBudgetLedgerRecord;
    cloudEvent: CloudEventEnvelope;
  }> {
    if (input.tokenQuota !== undefined) {
      if (actor.role !== "ADMIN") {
        throw new AiRouterDlpError(
          "FORBIDDEN",
          403,
          "Only ADMIN actors may update tenant token quota",
        );
      }
      const ledger = await this.repository.updateBudgetQuota(
        actor.teamId,
        input.tokenQuota,
        input.expectedVersion,
        this.computeLedgerChecksum,
      );
      const cloudEvent = buildCloudEvent({
        subject: `team/${actor.teamId}/budget`,
        data: {
          action: "budget.updated",
          teamId: actor.teamId,
          tokenQuota: ledger.tokenQuota,
          tokensConsumed: ledger.tokensConsumed,
          version: ledger.version,
        },
      });
      return { ledger, cloudEvent };
    }

    if (!input.id) {
      throw new AiRouterDlpError(
        "VALIDATION_ERROR",
        400,
        "Trace id is required when updating trace fields",
      );
    }

    const sanitizedNotes =
      input.notes !== undefined
        ? redactSensitiveContent(input.notes).redactedText
        : undefined;

    const trace = await this.repository.updateTraceOptimistic({
      teamId: actor.teamId,
      id: input.id,
      expectedVersion: input.expectedVersion,
      status: input.status,
      notes: sanitizedNotes,
      computeTraceChecksum: this.computeTraceChecksum,
    });

    const cloudEvent = buildCloudEvent({
      subject: `team/${actor.teamId}/trace/${trace.id}`,
      data: {
        action: "trace.updated",
        teamId: actor.teamId,
        traceId: trace.id,
        status: trace.status,
        version: trace.version,
      },
    });

    return { trace, cloudEvent };
  }

  /**
   * Soft-deletes a routing trace while keeping AiTenantBudgetLedger strictly immutable.
   */
  async deleteTrace(
    actor: RequestActor,
    input: TraceDeleteInput,
  ): Promise<{
    trace: AiRoutingTraceRecord;
    ledger: AiTenantBudgetLedgerRecord;
    cloudEvent: CloudEventEnvelope;
  }> {
    const { trace, ledger } = await this.repository.softDeleteTrace(
      actor.teamId,
      input.id,
      input.expectedVersion,
    );

    const cloudEvent = buildCloudEvent({
      subject: `team/${actor.teamId}/trace/${trace.id}`,
      data: {
        action: "trace.soft_deleted",
        teamId: actor.teamId,
        traceId: trace.id,
        deletedAt: trace.deletedAt?.toISOString() ?? null,
        budgetRefunded: false,
        tokensConsumed: ledger.tokensConsumed,
      },
    });

    return { trace, ledger, cloudEvent };
  }
}
