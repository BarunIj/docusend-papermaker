import {
  createCloudEvent,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import { computeAuditChecksum } from "./crypto";
import {
  PrismaExcelCellMaskingRepository,
  type ExcelCellMaskingRepository,
} from "./repository";
import {
  EVENT_SOURCE,
  EVENT_TYPE,
  ExcelCellMaskingServiceError,
  FEATURE_ID,
  MASKED_CELL_PLACEHOLDER,
  type CreateExcelCellMaskingInput,
  type ExcelCellMaskingPolicyDTO,
  type ExcelCellMaskingPolicyRecord,
  type ExcelCellMaskingStatus,
  type ExcelSheetInput,
  type MaskedExcelCell,
  type MaskedExcelSheet,
  type MaskWorkbookResult,
  type ServiceMutationResult,
  type UpdateExcelCellMaskingInput,
} from "./types";

function normalizeNameList(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of values) {
    if (typeof v === "string") {
      const trimmed = v.trim();
      if (trimmed && !seen.has(trimmed.toLowerCase())) {
        seen.add(trimmed.toLowerCase());
        out.push(trimmed);
      }
    }
  }
  return out;
}

function isFormulaExpression(value: string): boolean {
  return /^\s*[=+\-@]/.test(value);
}

/**
 * Deterministic cell-level Excel/CSV formula & tab masking helper.
 *
 * Guarantees:
 * - Zero formula leaks: formulas (e.g. `=SUM(A1:A10)`) are never emitted in output;
 *   evaluated display values are preserved instead. If `displayValue` itself looks
 *   like a raw formula, it is sanitized to `[MASKED]`.
 * - Hidden & ACL-masked tabs are dropped completely before serialization.
 * - ACL-masked columns have display values replaced with `[MASKED]`.
 * - `allowRawDownload` is unconditionally `false`.
 */
export function applyCellMasking(params: {
  sheets: ExcelSheetInput[];
  maskedTabs: string[];
  maskedColumns: string[];
  stripFormulas?: boolean;
}): MaskWorkbookResult {
  const stripFormulas = params.stripFormulas ?? true;
  const blockedTabs = new Set(
    params.maskedTabs.map((tab) => tab.trim().toLowerCase()).filter(Boolean),
  );
  const blockedColumns = new Set(
    params.maskedColumns.map((col) => col.trim().toLowerCase()).filter(Boolean),
  );

  const visibleTabs: MaskedExcelSheet[] = [];
  let hiddenTabCount = 0;
  let maskedColumnCount = 0;
  let formulasStrippedCount = 0;

  for (const sheet of params.sheets) {
    const normalizedTab = sheet.tabName.trim().toLowerCase();
    if (sheet.hidden === true || blockedTabs.has(normalizedTab)) {
      hiddenTabCount += 1;
      continue;
    }

    const maskedRows: MaskedExcelCell[][] = sheet.rows.map((row) =>
      row.map((cell) => {
        const normalizedCol = cell.column.trim().toLowerCase();
        const isColMasked = blockedColumns.has(normalizedCol);
        const hasFormula =
          typeof cell.formula === "string" && cell.formula.trim().length > 0;
        const displayLooksLikeFormula = isFormulaExpression(cell.displayValue);
        const formulaStripped =
          hasFormula || (stripFormulas && displayLooksLikeFormula);

        if (formulaStripped) {
          formulasStrippedCount += 1;
        }

        if (isColMasked) {
          maskedColumnCount += 1;
          return {
            column: cell.column,
            displayValue: MASKED_CELL_PLACEHOLDER,
            masked: true,
            formulaStripped,
          };
        }

        const safeDisplayValue =
          stripFormulas && displayLooksLikeFormula
            ? MASKED_CELL_PLACEHOLDER
            : cell.displayValue;

        return {
          column: cell.column,
          displayValue: safeDisplayValue,
          masked: stripFormulas && displayLooksLikeFormula,
          formulaStripped,
        };
      }),
    );

    visibleTabs.push({
      tabName: sheet.tabName,
      rows: maskedRows,
    });
  }

  return {
    visibleTabs,
    hiddenTabCount,
    maskedColumnCount,
    formulasStrippedCount,
    allowRawDownload: false,
  };
}

function toRecordObject(value: unknown): Record<string, unknown> {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function toDTO(
  record: ExcelCellMaskingPolicyRecord,
): ExcelCellMaskingPolicyDTO {
  const payload = toRecordObject(record.payloadJson);
  const preview =
    payload.maskedPreview &&
    typeof payload.maskedPreview === "object" &&
    !Array.isArray(payload.maskedPreview)
      ? (payload.maskedPreview as MaskWorkbookResult)
      : null;

  return {
    id: record.id,
    teamId: record.teamId,
    idempotencyKey: record.idempotencyKey,
    documentId: record.documentId,
    maskedTabs: normalizeNameList(record.maskedTabsJson),
    maskedColumns: normalizeNameList(record.maskedColumnsJson),
    stripFormulas: record.stripFormulas,
    allowRawDownload: false,
    status: record.status,
    version: record.version,
    auditChecksum: record.auditChecksum,
    maskedPreview: preview,
    payload,
    createdByUserId: record.createdByUserId,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

export interface ExcelCellMaskingServiceOptions {
  repository?: ExcelCellMaskingRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
}

export class ExcelCellMaskingService {
  private readonly repository: ExcelCellMaskingRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;

  constructor(options: ExcelCellMaskingServiceOptions = {}) {
    this.repository =
      options.repository ?? new PrismaExcelCellMaskingRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options.signingSecret;
  }

  private assertResilience(teamId: string): void {
    const rate = this.rateLimiter.consume(teamId);
    if (!rate.allowed) {
      throw new ExcelCellMaskingServiceError(
        429,
        "RATE_LIMITED",
        `Rate limit exceeded for team "${teamId}". Retry after ${rate.retryAfterSec}s.`,
        rate.retryAfterSec,
      );
    }

    if (this.circuitBreaker.isOpen(teamId)) {
      throw new ExcelCellMaskingServiceError(
        503,
        "CIRCUIT_OPEN",
        `Service temporarily degraded for team "${teamId}".`,
      );
    }
  }

  private async runWithCircuitBreaker<T>(
    teamId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    try {
      const result = await fn();
      this.circuitBreaker.recordSuccess(teamId);
      return result;
    } catch (error) {
      if (error instanceof ExcelCellMaskingServiceError) {
        if (error.httpStatus >= 500) {
          this.circuitBreaker.recordFailure(teamId);
        }
        throw error;
      }
      this.circuitBreaker.recordFailure(teamId);
      throw new ExcelCellMaskingServiceError(
        500,
        "PERSISTENCE_ERROR",
        error instanceof Error
          ? error.message
          : "Unexpected persistence error.",
      );
    }
  }

  async listPolicies(params: {
    teamId: string;
    documentId?: string;
    status?: ExcelCellMaskingStatus;
  }): Promise<ExcelCellMaskingPolicyDTO[]> {
    this.assertResilience(params.teamId);
    const records = await this.runWithCircuitBreaker(params.teamId, () =>
      this.repository.listByTeam({
        teamId: params.teamId,
        documentId: params.documentId,
        status: params.status,
      }),
    );
    return records.map((record) => toDTO(record));
  }

  async createPolicy(
    input: CreateExcelCellMaskingInput,
  ): Promise<ServiceMutationResult<ExcelCellMaskingPolicyDTO>> {
    this.assertResilience(input.teamId);

    if (input.allowRawDownload) {
      throw new ExcelCellMaskingServiceError(
        400,
        "RAW_DOWNLOAD_FORBIDDEN",
        "Raw download cannot be enabled for masked Excel/CSV policies.",
      );
    }

    if (!input.stripFormulas) {
      throw new ExcelCellMaskingServiceError(
        400,
        "FORMULA_STRIPPING_REQUIRED",
        "Formula stripping must remain enabled to prevent formula leaks.",
      );
    }

    const existing = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.findByTeamAndIdempotencyKey(
        input.teamId,
        input.idempotencyKey,
      ),
    );
    if (existing) {
      const dto = toDTO(existing);
      return {
        item: dto,
        replayed: true,
        event: createCloudEvent({
          type: EVENT_TYPE,
          source: EVENT_SOURCE,
          subject: dto.id,
          data: {
            featureId: FEATURE_ID,
            action: "policy.replayed",
            teamId: dto.teamId,
            policyId: dto.id,
            documentId: dto.documentId,
            status: dto.status,
            version: dto.version,
          },
        }),
      };
    }

    const maskedTabs = normalizeNameList(input.maskedTabs);
    const maskedColumns = normalizeNameList(input.maskedColumns);
    const maskedPreview = input.sheets
      ? applyCellMasking({
          sheets: input.sheets,
          maskedTabs,
          maskedColumns,
          stripFormulas: true,
        })
      : null;

    const payloadJson: Record<string, unknown> = {
      featureId: FEATURE_ID,
      eventType: EVENT_TYPE,
      documentId: input.documentId,
      maskedTabs,
      maskedColumns,
      stripFormulas: true,
      allowRawDownload: false,
      maskedPreview,
      metadata: input.metadata ?? {},
    };

    const auditChecksum = computeAuditChecksum(payloadJson, this.signingSecret);

    const created = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        documentId: input.documentId,
        maskedTabsJson: maskedTabs,
        maskedColumnsJson: maskedColumns,
        stripFormulas: true,
        allowRawDownload: false,
        status: "ACTIVE",
        version: 1,
        auditChecksum,
        payloadJson,
        createdByUserId: input.createdByUserId,
      }),
    );

    const dto = toDTO(created);
    return {
      item: dto,
      replayed: false,
      event: createCloudEvent({
        type: EVENT_TYPE,
        source: EVENT_SOURCE,
        subject: dto.id,
        data: {
          featureId: FEATURE_ID,
          action: "policy.created",
          teamId: dto.teamId,
          policyId: dto.id,
          documentId: dto.documentId,
          status: dto.status,
          version: dto.version,
          auditChecksum: dto.auditChecksum,
          allowRawDownload: false,
        },
      }),
    };
  }

  async updatePolicy(
    input: UpdateExcelCellMaskingInput,
  ): Promise<ServiceMutationResult<ExcelCellMaskingPolicyDTO>> {
    this.assertResilience(input.teamId);

    if (input.allowRawDownload === true) {
      throw new ExcelCellMaskingServiceError(
        400,
        "RAW_DOWNLOAD_FORBIDDEN",
        "Raw download cannot be enabled for masked Excel/CSV policies.",
      );
    }

    if (input.stripFormulas === false) {
      throw new ExcelCellMaskingServiceError(
        400,
        "FORMULA_STRIPPING_REQUIRED",
        "Formula stripping must remain enabled to prevent formula leaks.",
      );
    }

    const current = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.findByIdAndTeam(input.id, input.teamId),
    );
    if (!current) {
      throw new ExcelCellMaskingServiceError(
        404,
        "POLICY_NOT_FOUND",
        `Masking policy "${input.id}" not found for team "${input.teamId}".`,
      );
    }

    if (current.version !== input.expectedVersion) {
      throw new ExcelCellMaskingServiceError(
        409,
        "VERSION_CONFLICT",
        `Version conflict: expected ${input.expectedVersion}, actual ${current.version}.`,
      );
    }

    const nextMaskedTabs =
      input.maskedTabs !== undefined
        ? normalizeNameList(input.maskedTabs)
        : normalizeNameList(current.maskedTabsJson);
    const nextMaskedColumns =
      input.maskedColumns !== undefined
        ? normalizeNameList(input.maskedColumns)
        : normalizeNameList(current.maskedColumnsJson);
    const nextStatus = input.status ?? current.status;

    const currentPayload = toRecordObject(current.payloadJson);
    const nextPayload: Record<string, unknown> = {
      ...currentPayload,
      featureId: FEATURE_ID,
      eventType: EVENT_TYPE,
      documentId: current.documentId,
      maskedTabs: nextMaskedTabs,
      maskedColumns: nextMaskedColumns,
      stripFormulas: true,
      allowRawDownload: false,
      status: nextStatus,
      version: current.version + 1,
      metadata:
        input.metadata !== undefined
          ? input.metadata
          : toRecordObject(currentPayload.metadata),
    };

    const auditChecksum = computeAuditChecksum(nextPayload, this.signingSecret);

    const updated = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.updateWithVersion({
        id: input.id,
        teamId: input.teamId,
        expectedVersion: input.expectedVersion,
        status: nextStatus,
        maskedTabsJson: nextMaskedTabs,
        maskedColumnsJson: nextMaskedColumns,
        stripFormulas: true,
        allowRawDownload: false,
        auditChecksum,
        payloadJson: nextPayload,
      }),
    );

    if (!updated) {
      throw new ExcelCellMaskingServiceError(
        409,
        "VERSION_CONFLICT",
        `Concurrent modification detected for policy "${input.id}".`,
      );
    }

    const dto = toDTO(updated);
    return {
      item: dto,
      replayed: false,
      event: createCloudEvent({
        type: EVENT_TYPE,
        source: EVENT_SOURCE,
        subject: dto.id,
        data: {
          featureId: FEATURE_ID,
          action: "policy.updated",
          teamId: dto.teamId,
          policyId: dto.id,
          documentId: dto.documentId,
          status: dto.status,
          version: dto.version,
          auditChecksum: dto.auditChecksum,
        },
      }),
    };
  }

  async deletePolicy(params: { id: string; teamId: string }): Promise<{
    deleted: boolean;
    event: ReturnType<typeof createCloudEvent<Record<string, unknown>>>;
  }> {
    this.assertResilience(params.teamId);

    const deleted = await this.runWithCircuitBreaker(params.teamId, () =>
      this.repository.deleteByIdAndTeam(params.id, params.teamId),
    );
    if (!deleted) {
      throw new ExcelCellMaskingServiceError(
        404,
        "POLICY_NOT_FOUND",
        `Masking policy "${params.id}" not found for team "${params.teamId}".`,
      );
    }

    return {
      deleted: true,
      event: createCloudEvent({
        type: EVENT_TYPE,
        source: EVENT_SOURCE,
        subject: params.id,
        data: {
          featureId: FEATURE_ID,
          action: "policy.deleted",
          teamId: params.teamId,
          policyId: params.id,
        },
      }),
    };
  }
}
