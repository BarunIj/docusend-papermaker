import { Prisma } from "@prisma/client";

import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";

import {
  computeGoldenCellParityHash,
  computeUsageEventHash,
  generateRecordId,
  resolveCapTableSigningSecret,
  verifyGoldenCellParity,
} from "./crypto";
import type { CapTableSandboxRepository } from "./repository";
import {
  type ArrProjectionYear,
  CapTableSandboxError,
  type CapTableSandboxModelRecord,
  type CapTableSandboxModelView,
  type CapTableSandboxUsageEventRecord,
  type CapTableScenarioInputs,
  type CapTableScenarioOutput,
  type CreateSandboxModelInput,
  DEFAULT_SLIDER_BOUNDS,
  type SimulateScenarioInput,
  type SliderBounds,
  type UpdateSandboxModelInput,
} from "./types";

// Round financial cells once, using decimal half-up, including exact ties.
const Decimal = Prisma.Decimal;
function round2(value: Prisma.Decimal): number {
  return value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
}

function mergeBounds(overrides?: Partial<SliderBounds>): SliderBounds {
  const merged: SliderBounds = {
    preMoneyValuationUsd: {
      min:
        overrides?.preMoneyValuationUsd?.min ??
        DEFAULT_SLIDER_BOUNDS.preMoneyValuationUsd.min,
      max:
        overrides?.preMoneyValuationUsd?.max ??
        DEFAULT_SLIDER_BOUNDS.preMoneyValuationUsd.max,
    },
    newInvestmentUsd: {
      min:
        overrides?.newInvestmentUsd?.min ??
        DEFAULT_SLIDER_BOUNDS.newInvestmentUsd.min,
      max:
        overrides?.newInvestmentUsd?.max ??
        DEFAULT_SLIDER_BOUNDS.newInvestmentUsd.max,
    },
    optionPoolPct: {
      min:
        overrides?.optionPoolPct?.min ??
        DEFAULT_SLIDER_BOUNDS.optionPoolPct.min,
      max:
        overrides?.optionPoolPct?.max ??
        DEFAULT_SLIDER_BOUNDS.optionPoolPct.max,
    },
    revenueGrowthPct: {
      min:
        overrides?.revenueGrowthPct?.min ??
        DEFAULT_SLIDER_BOUNDS.revenueGrowthPct.min,
      max:
        overrides?.revenueGrowthPct?.max ??
        DEFAULT_SLIDER_BOUNDS.revenueGrowthPct.max,
    },
    grossMarginPct: {
      min:
        overrides?.grossMarginPct?.min ??
        DEFAULT_SLIDER_BOUNDS.grossMarginPct.min,
      max:
        overrides?.grossMarginPct?.max ??
        DEFAULT_SLIDER_BOUNDS.grossMarginPct.max,
    },
  };

  for (const [key, range] of Object.entries(merged)) {
    const cap = DEFAULT_SLIDER_BOUNDS[key as keyof SliderBounds];
    if (
      !Number.isFinite(range.min) ||
      !Number.isFinite(range.max) ||
      range.min > range.max ||
      range.min < cap.min ||
      range.max > cap.max
    ) {
      throw new CapTableSandboxError(
        400,
        "INVALID_BOUNDS",
        `Slider bounds for "${key}" must be within [${cap.min}, ${cap.max}] with min <= max.`,
      );
    }
  }

  return merged;
}

export function validateScenarioInputsAgainstBounds(
  inputs: CapTableScenarioInputs,
  bounds: SliderBounds,
): void {
  const checks: Array<[keyof SliderBounds, number]> = [
    ["preMoneyValuationUsd", inputs.preMoneyValuationUsd],
    ["newInvestmentUsd", inputs.newInvestmentUsd],
    ["optionPoolPct", inputs.optionPoolPct],
    ["revenueGrowthPct", inputs.revenueGrowthPct],
    ["grossMarginPct", inputs.grossMarginPct],
  ];

  for (const [field, value] of checks) {
    const range = bounds[field];
    if (!Number.isFinite(value) || value < range.min || value > range.max) {
      throw new CapTableSandboxError(
        400,
        "INPUT_OUT_OF_BOUNDS",
        `Slider value "${field}" (${value}) is outside allowed bounds [${range.min}, ${range.max}].`,
      );
    }
  }

  if (inputs.baseArrUsd !== undefined) {
    if (!Number.isFinite(inputs.baseArrUsd) || inputs.baseArrUsd <= 0) {
      throw new CapTableSandboxError(
        400,
        "INVALID_BASE_ARR",
        "baseArrUsd must be a positive finite number.",
      );
    }
  }
}

export function computeDeterministicScenario(
  inputs: CapTableScenarioInputs,
  bounds: SliderBounds = DEFAULT_SLIDER_BOUNDS,
): CapTableScenarioOutput {
  validateScenarioInputsAgainstBounds(inputs, bounds);

  const investment = new Decimal(inputs.newInvestmentUsd);
  const total = investment.plus(inputs.preMoneyValuationUsd);
  const postMoneyValuationUsd = round2(total);
  const investorOwnershipPct = round2(investment.mul(100).div(total));
  const optionPoolPct = round2(new Decimal(inputs.optionPoolPct));
  // The pool is part of pre-money capitalization. Existing owners receive
  // the displayed residual so the three percentages reconcile to 100.00.
  const optionPoolDilutionPct = round2(
    new Decimal(optionPoolPct).mul(inputs.preMoneyValuationUsd).div(total),
  );
  const existingHoldersOwnershipPct = round2(
    new Decimal(100).minus(investorOwnershipPct).minus(optionPoolDilutionPct),
  );
  const baseArrUsd = round2(
    new Decimal(
      inputs.baseArrUsd ?? Math.max(250_000, inputs.preMoneyValuationUsd * 0.1),
    ),
  );
  const growthFactor = new Decimal(inputs.revenueGrowthPct).div(100).plus(1);
  const marginFactor = new Decimal(inputs.grossMarginPct).div(100);
  const projections: ArrProjectionYear[] = ([1, 2, 3] as const).map((year) => {
    const arrUsd = round2(growthFactor.pow(year).mul(baseArrUsd));
    const grossProfitUsd = round2(marginFactor.mul(arrUsd));
    return { year, arrUsd, grossProfitUsd };
  });

  return {
    postMoneyValuationUsd,
    investorOwnershipPct,
    optionPoolPct,
    optionPoolDilutionPct,
    existingHoldersOwnershipPct,
    baseArrUsd,
    projections,
    allowRawSheetExport: false,
    computedAt: new Date().toISOString(),
  };
}

export interface CapTableSandboxServiceOptions {
  repository: CapTableSandboxRepository;
  secretResolver?: () => string;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
}

export class CapTableSandboxService {
  private readonly repo: CapTableSandboxRepository;
  private readonly secretResolver: () => string;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly degradedTenants = new Set<string>();

  constructor(options: CapTableSandboxServiceOptions) {
    this.repo = options.repository;
    this.secretResolver =
      options.secretResolver ?? resolveCapTableSigningSecret;
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
  }

  public isTenantDegraded(teamId: string): boolean {
    return this.degradedTenants.has(teamId);
  }

  public markTenantDegraded(teamId: string, degraded: boolean): void {
    if (degraded) {
      this.degradedTenants.add(teamId);
    } else {
      this.degradedTenants.delete(teamId);
    }
  }

  public resetResilienceState(teamId?: string): void {
    this.circuitBreaker.reset(teamId);
    this.rateLimiter.reset(teamId);
    if (teamId) {
      this.degradedTenants.delete(teamId);
    } else {
      this.degradedTenants.clear();
    }
  }

  private assertNotRawExportRequested(requested?: boolean): void {
    if (requested === true) {
      throw new CapTableSandboxError(
        403,
        "RAW_SHEET_EXPORT_FORBIDDEN",
        "Raw .xlsx spreadsheet export is strictly prohibited (0 raw sheet export policy).",
      );
    }
  }

  private enforceRateLimit(teamId: string): void {
    const decision = this.rateLimiter.consume(teamId, 1);
    if (!decision.allowed) {
      throw new CapTableSandboxError(
        429,
        "RATE_LIMITED",
        `Rate limit exceeded for tenant. Retry after ${decision.retryAfterSec}s.`,
        decision.retryAfterSec,
      );
    }
  }

  private enforceCircuitBreaker(teamId: string): void {
    if (this.circuitBreaker.isOpen(teamId)) {
      this.degradedTenants.add(teamId);
      throw new CapTableSandboxError(
        503,
        "CIRCUIT_BREAKER_OPEN",
        "Cap-table sandbox service temporarily unavailable for this tenant (circuit breaker open).",
      );
    }
  }

  private async withResilience<T>(
    teamId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    this.enforceCircuitBreaker(teamId);
    this.enforceRateLimit(teamId);
    try {
      const result = await fn();
      this.circuitBreaker.recordSuccess(teamId);
      this.degradedTenants.delete(teamId);
      return result;
    } catch (error) {
      if (
        error instanceof CapTableSandboxError ||
        error instanceof EnvConfigError
      ) {
        throw error;
      }
      const opened = this.circuitBreaker.recordFailure(teamId);
      if (opened) {
        this.degradedTenants.add(teamId);
        throw new CapTableSandboxError(
          503,
          "CIRCUIT_BREAKER_OPEN",
          "Cap-table sandbox service opened circuit breaker after repeated failures.",
        );
      }
      throw error;
    }
  }

  private buildView(
    model: CapTableSandboxModelRecord,
    replayed = false,
  ): CapTableSandboxModelView {
    const output = model.scenarioOutputJson as CapTableScenarioOutput;
    const parity = verifyGoldenCellParity(output, model.goldenCellParityHash);
    return {
      model: {
        ...model,
        allowRawSheetExport: false,
      },
      goldenCellParity: parity,
      degraded: this.degradedTenants.has(model.teamId),
      replayed,
    };
  }

  private async recordUsageEvent(
    params: {
      teamId: string;
      modelId: string | null;
      actorId: string;
      eventType: string;
      units?: number;
      idempotencyKey: string;
      metadataJson?: Record<string, unknown>;
    },
    secret: string,
  ): Promise<CapTableSandboxUsageEventRecord> {
    const existing = await this.repo.findUsageEventByIdempotencyKey(
      params.teamId,
      params.idempotencyKey,
    );
    if (existing) return existing;

    const units = params.units ?? 1;
    const metadataJson = params.metadataJson ?? {};
    const eventHash = computeUsageEventHash(
      {
        teamId: params.teamId,
        modelId: params.modelId,
        actorId: params.actorId,
        eventType: params.eventType,
        units,
        idempotencyKey: params.idempotencyKey,
        metadataJson,
      },
      secret,
    );

    return this.repo.createUsageEvent({
      teamId: params.teamId,
      modelId: params.modelId,
      actorId: params.actorId,
      eventType: params.eventType,
      units,
      idempotencyKey: params.idempotencyKey,
      eventHash,
      metadataJson,
    });
  }

  async listModels(
    teamId: string,
    options?: { dataroomId?: string; status?: string },
  ): Promise<{ models: CapTableSandboxModelView[]; degraded: boolean }> {
    return this.withResilience(teamId, async () => {
      const records = await this.repo.listModels(teamId, options);
      return {
        models: records.map((r) => this.buildView(r, false)),
        degraded: this.degradedTenants.has(teamId),
      };
    });
  }

  async getModel(
    teamId: string,
    id: string,
  ): Promise<CapTableSandboxModelView> {
    return this.withResilience(teamId, async () => {
      const model = await this.repo.findModelById(teamId, id);
      if (!model) {
        throw new CapTableSandboxError(
          404,
          "MODEL_NOT_FOUND",
          `Cap-table sandbox model "${id}" not found.`,
        );
      }
      return this.buildView(model, false);
    });
  }

  async createModel(
    input: CreateSandboxModelInput,
  ): Promise<CapTableSandboxModelView> {
    this.assertNotRawExportRequested(input.allowRawSheetExport);

    return this.withResilience(input.teamId, async () => {
      const secret = this.secretResolver();

      const existing = await this.repo.findModelByIdempotencyKey(
        input.teamId,
        input.idempotencyKey,
      );
      if (existing) {
        return this.buildView(existing, true);
      }

      const bounds = mergeBounds(input.bounds);
      const revenueGrowthPct = input.revenueGrowthPct ?? 45;
      const grossMarginPct = input.grossMarginPct ?? 75;

      const scenarioOutput = computeDeterministicScenario(
        {
          preMoneyValuationUsd: input.preMoneyValuationUsd,
          newInvestmentUsd: input.newInvestmentUsd,
          optionPoolPct: input.optionPoolPct,
          revenueGrowthPct,
          grossMarginPct,
          baseArrUsd: input.baseArrUsd,
        },
        bounds,
      );
      const goldenCellParityHash = computeGoldenCellParityHash(scenarioOutput);

      const created = await this.repo.createModel({
        teamId: input.teamId,
        dataroomId: input.dataroomId,
        name: input.name,
        status: "ACTIVE",
        preMoneyValuationUsd: input.preMoneyValuationUsd,
        newInvestmentUsd: input.newInvestmentUsd,
        optionPoolPct: input.optionPoolPct,
        revenueGrowthPct,
        grossMarginPct,
        boundsJson: bounds as unknown as Record<string, unknown>,
        scenarioOutputJson: scenarioOutput as unknown as Record<
          string,
          unknown
        >,
        goldenCellParityHash,
        allowRawSheetExport: false,
        idempotencyKey: input.idempotencyKey,
      });

      await this.recordUsageEvent(
        {
          teamId: input.teamId,
          modelId: created.id,
          actorId: input.actorId,
          eventType: "MODEL_CREATED",
          idempotencyKey: `${input.idempotencyKey}:create`,
          metadataJson: {
            goldenCellParityHash,
            allowRawSheetExport: false,
          },
        },
        secret,
      );

      return this.buildView(created, false);
    });
  }

  async simulateScenario(input: SimulateScenarioInput): Promise<{
    modelId: string;
    scenarioOutput: CapTableScenarioOutput;
    goldenCellParityHash: string;
    goldenCellParityValid: boolean;
    degraded: boolean;
  }> {
    this.assertNotRawExportRequested(input.requestRawSheetExport);

    return this.withResilience(input.teamId, async () => {
      const secret = this.secretResolver();
      const model = await this.repo.findModelById(input.teamId, input.id);
      if (!model) {
        throw new CapTableSandboxError(
          404,
          "MODEL_NOT_FOUND",
          `Cap-table sandbox model "${input.id}" not found.`,
        );
      }

      const bounds = mergeBounds(model.boundsJson as Partial<SliderBounds>);
      const scenarioOutput = computeDeterministicScenario(
        {
          preMoneyValuationUsd:
            input.preMoneyValuationUsd ?? model.preMoneyValuationUsd,
          newInvestmentUsd: input.newInvestmentUsd ?? model.newInvestmentUsd,
          optionPoolPct: input.optionPoolPct ?? model.optionPoolPct,
          revenueGrowthPct: input.revenueGrowthPct ?? model.revenueGrowthPct,
          grossMarginPct: input.grossMarginPct ?? model.grossMarginPct,
          baseArrUsd:
            input.baseArrUsd ??
            (model.scenarioOutputJson as Partial<CapTableScenarioOutput>)
              .baseArrUsd,
        },
        bounds,
      );
      const goldenCellParityHash = computeGoldenCellParityHash(scenarioOutput);
      const parity = verifyGoldenCellParity(
        scenarioOutput,
        goldenCellParityHash,
      );

      await this.recordUsageEvent(
        {
          teamId: input.teamId,
          modelId: model.id,
          actorId: input.actorId,
          eventType: "SCENARIO_SIMULATED",
          idempotencyKey: input.idempotencyKey ?? `sim:${generateRecordId()}`,
          metadataJson: {
            goldenCellParityHash,
            postMoneyValuationUsd: scenarioOutput.postMoneyValuationUsd,
            investorOwnershipPct: scenarioOutput.investorOwnershipPct,
          },
        },
        secret,
      );

      return {
        modelId: model.id,
        scenarioOutput,
        goldenCellParityHash,
        goldenCellParityValid: parity.valid,
        degraded: this.degradedTenants.has(input.teamId),
      };
    });
  }

  async updateModel(
    input: UpdateSandboxModelInput,
  ): Promise<CapTableSandboxModelView> {
    this.assertNotRawExportRequested(input.allowRawSheetExport);

    return this.withResilience(input.teamId, async () => {
      const secret = this.secretResolver();
      const existing = await this.repo.findModelById(input.teamId, input.id);
      if (!existing) {
        throw new CapTableSandboxError(
          404,
          "MODEL_NOT_FOUND",
          `Cap-table sandbox model "${input.id}" not found.`,
        );
      }

      if (existing.version !== input.expectedVersion) {
        throw new CapTableSandboxError(
          409,
          "VERSION_CONFLICT",
          `Optimistic locking conflict: expected version ${input.expectedVersion}, actual version ${existing.version}.`,
        );
      }

      const bounds = mergeBounds(
        input.bounds ?? (existing.boundsJson as Partial<SliderBounds>),
      );
      const nextPreMoney =
        input.preMoneyValuationUsd ?? existing.preMoneyValuationUsd;
      const nextInvestment =
        input.newInvestmentUsd ?? existing.newInvestmentUsd;
      const nextOptionPool = input.optionPoolPct ?? existing.optionPoolPct;
      const nextGrowth = input.revenueGrowthPct ?? existing.revenueGrowthPct;
      const nextMargin = input.grossMarginPct ?? existing.grossMarginPct;
      const nextBaseArr =
        input.baseArrUsd ??
        (existing.scenarioOutputJson as Partial<CapTableScenarioOutput>)
          .baseArrUsd;

      const scenarioOutput = computeDeterministicScenario(
        {
          preMoneyValuationUsd: nextPreMoney,
          newInvestmentUsd: nextInvestment,
          optionPoolPct: nextOptionPool,
          revenueGrowthPct: nextGrowth,
          grossMarginPct: nextMargin,
          baseArrUsd: nextBaseArr,
        },
        bounds,
      );
      const goldenCellParityHash = computeGoldenCellParityHash(scenarioOutput);

      const updated = await this.repo.updateModelWithVersion({
        id: input.id,
        teamId: input.teamId,
        expectedVersion: input.expectedVersion,
        data: {
          name: input.name,
          status: input.status,
          preMoneyValuationUsd: nextPreMoney,
          newInvestmentUsd: nextInvestment,
          optionPoolPct: nextOptionPool,
          revenueGrowthPct: nextGrowth,
          grossMarginPct: nextMargin,
          boundsJson: bounds as unknown as Record<string, unknown>,
          scenarioOutputJson: scenarioOutput as unknown as Record<
            string,
            unknown
          >,
          goldenCellParityHash,
          allowRawSheetExport: false,
        },
      });

      if (!updated) {
        throw new CapTableSandboxError(
          409,
          "VERSION_CONFLICT",
          `Optimistic locking conflict while updating model "${input.id}".`,
        );
      }

      await this.recordUsageEvent(
        {
          teamId: input.teamId,
          modelId: updated.id,
          actorId: input.actorId,
          eventType: "MODEL_UPDATED",
          idempotencyKey:
            input.idempotencyKey ?? `upd:${updated.id}:v${updated.version}`,
          metadataJson: {
            version: updated.version,
            goldenCellParityHash,
          },
        },
        secret,
      );

      return this.buildView(updated, false);
    });
  }

  async deleteModel(
    teamId: string,
    id: string,
  ): Promise<{ deleted: true; id: string }> {
    return this.withResilience(teamId, async () => {
      const deleted = await this.repo.deleteModelCascade(teamId, id);
      if (!deleted) {
        throw new CapTableSandboxError(
          404,
          "MODEL_NOT_FOUND",
          `Cap-table sandbox model "${id}" not found.`,
        );
      }
      return { deleted: true, id };
    });
  }

  async listUsageEvents(
    teamId: string,
    modelId?: string,
  ): Promise<CapTableSandboxUsageEventRecord[]> {
    return this.withResilience(teamId, async () => {
      return this.repo.listUsageEvents(teamId, modelId);
    });
  }
}
