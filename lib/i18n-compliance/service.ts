import { gzipSync } from "node:zlib";
import {
  createCloudEvent,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  type CloudEventEnvelope,
} from "@/lib/api/v2/docusend-env";
import { computeBundleAuditChecksum } from "./crypto.ts";
import {
  PrismaI18nComplianceRepository,
  type I18nComplianceRepository,
} from "./repository.ts";
import {
  FEATURE_ID,
  I18N_COMPLIANCE_EVENT_SOURCE,
  I18N_COMPLIANCE_EVENT_TYPE,
  I18nComplianceError,
  MAX_GZIP_BUNDLE_BYTES,
  RTL_BASE_LOCALES,
  type BundleStatus,
  type CreateI18nBundleInput,
  type DeleteI18nBundleInput,
  type I18nComplianceEventData,
  type I18nDeleteResult,
  type I18nMutationResult,
  type I18nOverrideBundleDTO,
  type I18nOverrideBundleRecord,
  type ListI18nBundlesFilter,
  type TextDirection,
  type UpdateI18nBundleInput,
} from "./types.ts";

export function detectTextDirection(locale: string): TextDirection {
  const normalized = locale.trim().toLowerCase();
  const baseLang = normalized.split(/[-_]/)[0] ?? "";
  return (RTL_BASE_LOCALES as readonly string[]).includes(baseLang)
    ? "RTL"
    : "LTR";
}

export function measurePayloadGzipBytes(
  payloadJson: Record<string, unknown>,
): number {
  const raw = JSON.stringify(payloadJson);
  return gzipSync(Buffer.from(raw, "utf8")).length;
}

export function isGzipBundleSlaCompliant(gzipSizeBytes: number): boolean {
  return gzipSizeBytes < MAX_GZIP_BUNDLE_BYTES;
}

function toDTO(record: I18nOverrideBundleRecord): I18nOverrideBundleDTO {
  return {
    id: record.id,
    teamId: record.teamId,
    idempotencyKey: record.idempotencyKey,
    locale: record.locale,
    direction: record.direction,
    regionCode: record.regionCode,
    gzipSizeBytes: record.gzipSizeBytes,
    slaCompliant: isGzipBundleSlaCompliant(record.gzipSizeBytes),
    slaMaxBytes: MAX_GZIP_BUNDLE_BYTES,
    status: record.status,
    version: record.version,
    auditChecksum: record.auditChecksum,
    payloadJson: record.payloadJson,
    createdByUserId: record.createdByUserId,
    createdAt:
      record.createdAt instanceof Date
        ? record.createdAt.toISOString()
        : String(record.createdAt),
    updatedAt:
      record.updatedAt instanceof Date
        ? record.updatedAt.toISOString()
        : String(record.updatedAt),
  };
}

function buildEvent(
  action: I18nComplianceEventData["action"],
  dto: I18nOverrideBundleDTO,
): CloudEventEnvelope<I18nComplianceEventData> {
  return createCloudEvent<I18nComplianceEventData>({
    type: I18N_COMPLIANCE_EVENT_TYPE,
    source: I18N_COMPLIANCE_EVENT_SOURCE,
    subject: `${dto.teamId}/${dto.id}`,
    data: {
      featureId: FEATURE_ID,
      action,
      teamId: dto.teamId,
      bundleId: dto.id,
      locale: dto.locale,
      direction: dto.direction,
      regionCode: dto.regionCode,
      gzipSizeBytes: dto.gzipSizeBytes,
      slaCompliant: dto.slaCompliant,
      status: dto.status,
      version: dto.version,
      auditChecksum: dto.auditChecksum,
    },
  });
}

export interface I18nComplianceServiceOptions {
  repository?: I18nComplianceRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
}

export class I18nComplianceService {
  private readonly repository: I18nComplianceRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;

  constructor(options: I18nComplianceServiceOptions = {}) {
    this.repository =
      options.repository ?? new PrismaI18nComplianceRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options.signingSecret;
  }

  private assertRateLimit(teamId: string): void {
    const result = this.rateLimiter.consume(teamId);
    if (!result.allowed) {
      throw new I18nComplianceError(
        429,
        "RATE_LIMIT_EXCEEDED",
        `Rate limit exceeded for team ${teamId}. Retry after ${result.retryAfterSec}s.`,
        result.retryAfterSec,
      );
    }
  }

  private assertCircuitClosed(teamId: string): void {
    if (this.circuitBreaker.isOpen(teamId)) {
      throw new I18nComplianceError(
        503,
        "CIRCUIT_BREAKER_OPEN",
        `Service temporarily degraded for team ${teamId} due to repeated upstream failures.`,
      );
    }
  }

  private async runResilient<T>(
    teamId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    this.assertRateLimit(teamId);
    this.assertCircuitClosed(teamId);
    try {
      const result = await operation();
      this.circuitBreaker.recordSuccess(teamId);
      return result;
    } catch (error) {
      if (error instanceof I18nComplianceError) {
        throw error;
      }
      this.circuitBreaker.recordFailure(teamId);
      throw error;
    }
  }

  async listBundles(
    filter: ListI18nBundlesFilter,
  ): Promise<I18nOverrideBundleDTO[]> {
    const rows = await this.runResilient(filter.teamId, () =>
      this.repository.list(filter),
    );
    return rows.map(toDTO);
  }

  async getBundleById(
    id: string,
    teamId: string,
  ): Promise<I18nOverrideBundleDTO> {
    const row = await this.runResilient(teamId, () =>
      this.repository.findById(id, teamId),
    );
    if (!row) {
      throw new I18nComplianceError(
        404,
        "BUNDLE_NOT_FOUND",
        `i18n override bundle "${id}" was not found for team "${teamId}".`,
      );
    }
    return toDTO(row);
  }

  async createBundle(
    input: CreateI18nBundleInput,
  ): Promise<I18nMutationResult> {
    return this.runResilient(input.teamId, async () => {
      const existing = await this.repository.findByIdempotencyKey(
        input.teamId,
        input.idempotencyKey,
      );
      if (existing) {
        const dto = toDTO(existing);
        return {
          bundle: dto,
          event: buildEvent("replayed", dto),
          idempotentReplay: true,
          degraded: dto.status === "DEGRADED" || !dto.slaCompliant,
          slaWarning: dto.slaCompliant
            ? undefined
            : `Bundle gzip size (${dto.gzipSizeBytes}B) violates <${MAX_GZIP_BUNDLE_BYTES}B SLA.`,
        };
      }

      const direction = input.direction ?? detectTextDirection(input.locale);
      const regionCode = (input.regionCode ?? "GLOBAL").toUpperCase();
      const computedGzip = measurePayloadGzipBytes(input.payloadJson);
      const gzipSizeBytes = input.gzipSizeBytes ?? computedGzip;
      const slaCompliant = isGzipBundleSlaCompliant(gzipSizeBytes);
      const status: BundleStatus = slaCompliant
        ? (input.status ?? "PUBLISHED")
        : "DEGRADED";

      const auditChecksum = computeBundleAuditChecksum(
        {
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          locale: input.locale,
          direction,
          regionCode,
          gzipSizeBytes,
          status,
          version: 1,
          payloadJson: input.payloadJson,
        },
        this.signingSecret,
      );

      const created = await this.repository.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        locale: input.locale,
        direction,
        regionCode,
        gzipSizeBytes,
        status,
        version: 1,
        auditChecksum,
        payloadJson: input.payloadJson,
        createdByUserId: input.createdByUserId,
      });

      const dto = toDTO(created);
      return {
        bundle: dto,
        event: buildEvent("created", dto),
        idempotentReplay: false,
        degraded: status === "DEGRADED",
        slaWarning: slaCompliant
          ? undefined
          : `Bundle gzip size (${gzipSizeBytes}B) violates <${MAX_GZIP_BUNDLE_BYTES}B SLA; marked DEGRADED.`,
      };
    });
  }

  async updateBundle(
    input: UpdateI18nBundleInput,
  ): Promise<I18nMutationResult> {
    return this.runResilient(input.teamId, async () => {
      const existing = await this.repository.findById(input.id, input.teamId);
      if (!existing) {
        throw new I18nComplianceError(
          404,
          "BUNDLE_NOT_FOUND",
          `i18n override bundle "${input.id}" was not found for team "${input.teamId}".`,
        );
      }

      if (existing.version !== input.expectedVersion) {
        throw new I18nComplianceError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock conflict for bundle "${input.id}": expected version ${input.expectedVersion}, actual ${existing.version}.`,
        );
      }

      const nextPayload = input.payloadJson ?? existing.payloadJson;
      const nextDirection = input.direction ?? existing.direction;
      const nextRegionCode = (
        input.regionCode ?? existing.regionCode
      ).toUpperCase();
      const nextGzipSizeBytes =
        input.gzipSizeBytes ??
        (input.payloadJson
          ? measurePayloadGzipBytes(nextPayload)
          : existing.gzipSizeBytes);
      const slaCompliant = isGzipBundleSlaCompliant(nextGzipSizeBytes);
      const requestedStatus = input.status ?? existing.status;
      const nextStatus: BundleStatus = slaCompliant
        ? requestedStatus
        : "DEGRADED";
      const nextVersion = existing.version + 1;

      const auditChecksum = computeBundleAuditChecksum(
        {
          teamId: existing.teamId,
          idempotencyKey: existing.idempotencyKey,
          locale: existing.locale,
          direction: nextDirection,
          regionCode: nextRegionCode,
          gzipSizeBytes: nextGzipSizeBytes,
          status: nextStatus,
          version: nextVersion,
          payloadJson: nextPayload,
        },
        this.signingSecret,
      );

      const updated = await this.repository.updateWithVersion({
        id: existing.id,
        teamId: existing.teamId,
        expectedVersion: input.expectedVersion,
        nextVersion,
        status: nextStatus,
        direction: nextDirection,
        regionCode: nextRegionCode,
        gzipSizeBytes: nextGzipSizeBytes,
        auditChecksum,
        payloadJson: nextPayload,
      });

      if (!updated) {
        throw new I18nComplianceError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock conflict while updating bundle "${input.id}".`,
        );
      }

      const dto = toDTO(updated);
      return {
        bundle: dto,
        event: buildEvent("updated", dto),
        idempotentReplay: false,
        degraded: nextStatus === "DEGRADED",
        slaWarning: slaCompliant
          ? undefined
          : `Bundle gzip size (${nextGzipSizeBytes}B) violates <${MAX_GZIP_BUNDLE_BYTES}B SLA; marked DEGRADED.`,
      };
    });
  }

  async deleteBundle(input: DeleteI18nBundleInput): Promise<I18nDeleteResult> {
    return this.runResilient(input.teamId, async () => {
      const existing = await this.repository.findById(input.id, input.teamId);
      if (!existing) {
        throw new I18nComplianceError(
          404,
          "BUNDLE_NOT_FOUND",
          `i18n override bundle "${input.id}" was not found for team "${input.teamId}".`,
        );
      }

      if (
        input.expectedVersion !== undefined &&
        existing.version !== input.expectedVersion
      ) {
        throw new I18nComplianceError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock conflict for bundle "${input.id}": expected version ${input.expectedVersion}, actual ${existing.version}.`,
        );
      }

      const deleted = await this.repository.deleteById(input.id, input.teamId);
      if (!deleted) {
        throw new I18nComplianceError(
          404,
          "BUNDLE_NOT_FOUND",
          `i18n override bundle "${input.id}" could not be deleted.`,
        );
      }

      const dto = toDTO(existing);
      return {
        deleted: true,
        id: existing.id,
        teamId: existing.teamId,
        event: buildEvent("deleted", dto),
      };
    });
  }
}

export const defaultI18nComplianceService = new I18nComplianceService();
