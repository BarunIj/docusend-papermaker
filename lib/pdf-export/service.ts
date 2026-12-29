import { randomUUID } from "node:crypto";
import type { AuthenticatedTeamContext } from "@/lib/api/v2/docusend-auth";
import {
  createCloudEvent,
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  computeArtifactSha256,
  computeAuditChecksum,
  serializeTemplateAst,
} from "./crypto";
import {
  PrismaPdfExportRepository,
  type PdfExportRepository,
} from "./repository";
import {
  PDF_EXPORT_EVENT_SOURCE,
  PDF_EXPORT_EVENT_TYPE,
  PDF_EXPORT_FEATURE_ID,
  PdfExportServiceError,
  type CreateExportJobInput,
  type DeleteExportJobInput,
  type DocumentExportJobRecord,
  type ExportJobDeleteResult,
  type ExportJobListResult,
  type ExportJobMutationResult,
  type ListExportJobsInput,
  type PdfExportCloudEvent,
  type PdfExportCloudEventData,
  type PdfExportStatus,
  type PdfTemplateAst,
  type UpdateExportJobInput,
} from "./types";

export interface PdfExportServiceOptions {
  repository?: PdfExportRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
  now?: () => number;
}

function isUniqueConstraintError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const maybeCode = (err as { code?: unknown }).code;
  return maybeCode === "P2002";
}

function computeDeterministicRenderMs(ast: PdfTemplateAst): number {
  const baseMs = ast.format === "BRANDED_REPORT_PDF" ? 220 : 140;
  const blockCost = ast.blocks.length * 45;
  const brandCost = ast.brand.watermarkText ? 35 : 15;
  return baseMs + blockCost + brandCost;
}

export class PdfExportService {
  private readonly repository: PdfExportRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;
  private readonly now: () => number;

  constructor(options: PdfExportServiceOptions = {}) {
    this.repository = options.repository ?? new PrismaPdfExportRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options.signingSecret;
    this.now = options.now ?? (() => Date.now());
  }

  private assertTenantIsolation(
    actor: AuthenticatedTeamContext,
    requestedTeamId: string,
  ): void {
    if (actor.teamId !== requestedTeamId) {
      throw new PdfExportServiceError(
        403,
        "TENANT_ISOLATION_VIOLATION",
        "Forbidden: requested teamId does not match authenticated team context.",
      );
    }
  }

  private enforceRateLimit(teamId: string): void {
    const decision = this.rateLimiter.consume(teamId, 1, this.now());
    if (!decision.allowed) {
      throw new PdfExportServiceError(
        429,
        "RATE_LIMITED",
        `Rate limit exceeded for team ${teamId}. Retry after ${decision.retryAfterSec}s.`,
        {
          retryAfterSec: decision.retryAfterSec,
          details: { remaining: decision.remaining },
        },
      );
    }
  }

  private buildCloudEvent(
    subject: string,
    data: PdfExportCloudEventData,
  ): PdfExportCloudEvent {
    return createCloudEvent<PdfExportCloudEventData>({
      type: PDF_EXPORT_EVENT_TYPE,
      source: PDF_EXPORT_EVENT_SOURCE,
      subject,
      data,
    });
  }

  public buildTemplateAst(input: CreateExportJobInput): PdfTemplateAst {
    return {
      schemaVersion: "1.0",
      featureId: PDF_EXPORT_FEATURE_ID,
      documentId: input.documentId,
      templateKey: input.templateKey,
      format: input.format,
      locale: input.locale,
      pageSize: input.pageSize,
      orientation: input.orientation,
      brand: input.brand,
      blocks: input.blocks,
      ...(input.metadata ? { metadata: input.metadata } : {}),
    };
  }

  public async listExportJobs(
    actor: AuthenticatedTeamContext,
    input: ListExportJobsInput,
  ): Promise<ExportJobListResult> {
    this.assertTenantIsolation(actor, input.teamId);
    this.enforceRateLimit(input.teamId);

    if (this.circuitBreaker.isOpen(input.teamId, this.now())) {
      return {
        items: [],
        total: 0,
        degraded: true,
      };
    }

    try {
      const items = await this.repository.listByTeam({
        teamId: input.teamId,
        documentId: input.documentId,
        status: input.status,
        limit: input.limit,
      });
      this.circuitBreaker.recordSuccess(input.teamId);
      return {
        items,
        total: items.length,
        degraded: false,
      };
    } catch (err) {
      if (
        err instanceof EnvConfigError ||
        err instanceof PdfExportServiceError
      ) {
        throw err;
      }
      const opened = this.circuitBreaker.recordFailure(
        input.teamId,
        this.now(),
      );
      if (opened) {
        return {
          items: [],
          total: 0,
          degraded: true,
        };
      }
      throw new PdfExportServiceError(
        503,
        "STORAGE_UNAVAILABLE",
        "Unable to load document export jobs from storage.",
      );
    }
  }

  public async createExportJob(
    actor: AuthenticatedTeamContext,
    input: CreateExportJobInput,
  ): Promise<ExportJobMutationResult> {
    this.assertTenantIsolation(actor, input.teamId);
    this.enforceRateLimit(input.teamId);

    const ast = this.buildTemplateAst(input);
    const canonicalAst = serializeTemplateAst(ast);
    const artifactSha256 = computeArtifactSha256(ast);
    const renderMs = input.renderMs ?? computeDeterministicRenderMs(ast);

    if (this.circuitBreaker.isOpen(input.teamId, this.now())) {
      const nowDate = new Date(this.now());
      const degradedStatus: PdfExportStatus = "DEGRADED";
      const auditChecksum = computeAuditChecksum(
        {
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          documentId: input.documentId,
          templateKey: input.templateKey,
          format: input.format,
          artifactSha256,
          status: degradedStatus,
          version: 1,
        },
        this.signingSecret,
      );
      const syntheticJob: DocumentExportJobRecord = {
        id: `degraded_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        documentId: input.documentId,
        templateKey: input.templateKey,
        format: input.format,
        artifactSha256,
        renderMs,
        status: degradedStatus,
        version: 1,
        auditChecksum,
        payloadJson: {
          ast,
          canonicalAstBytes: Buffer.byteLength(canonicalAst, "utf8"),
          degradedReason: "CIRCUIT_BREAKER_OPEN",
        },
        createdByUserId: actor.userId,
        createdAt: nowDate,
        updatedAt: nowDate,
      };
      const event = this.buildCloudEvent(
        `team/${input.teamId}/export/${syntheticJob.id}`,
        {
          featureId: PDF_EXPORT_FEATURE_ID,
          action: "degraded",
          teamId: input.teamId,
          jobId: syntheticJob.id,
          documentId: syntheticJob.documentId,
          templateKey: syntheticJob.templateKey,
          format: syntheticJob.format,
          artifactSha256: syntheticJob.artifactSha256,
          status: syntheticJob.status,
          version: syntheticJob.version,
          auditChecksum: syntheticJob.auditChecksum,
          actorUserId: actor.userId,
        },
      );
      return {
        job: syntheticJob,
        deduplicated: false,
        degraded: true,
        event,
      };
    }

    try {
      const existing = await this.repository.findByIdempotencyKey(
        input.teamId,
        input.idempotencyKey,
      );
      if (existing) {
        this.circuitBreaker.recordSuccess(input.teamId);
        const event = this.buildCloudEvent(
          `team/${input.teamId}/export/${existing.id}`,
          {
            featureId: PDF_EXPORT_FEATURE_ID,
            action: "deduplicated",
            teamId: existing.teamId,
            jobId: existing.id,
            documentId: existing.documentId,
            templateKey: existing.templateKey,
            format: existing.format,
            artifactSha256: existing.artifactSha256,
            status: existing.status,
            version: existing.version,
            auditChecksum: existing.auditChecksum,
            actorUserId: actor.userId,
          },
        );
        return {
          job: existing,
          deduplicated: true,
          degraded: existing.status === "DEGRADED",
          event,
        };
      }

      const initialStatus: PdfExportStatus = input.status ?? "COMPLETED";
      const auditChecksum = computeAuditChecksum(
        {
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          documentId: input.documentId,
          templateKey: input.templateKey,
          format: input.format,
          artifactSha256,
          status: initialStatus,
          version: 1,
        },
        this.signingSecret,
      );

      const created = await this.repository.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        documentId: input.documentId,
        templateKey: input.templateKey,
        format: input.format,
        artifactSha256,
        renderMs,
        status: initialStatus,
        version: 1,
        auditChecksum,
        payloadJson: {
          ast,
          canonicalAstBytes: Buffer.byteLength(canonicalAst, "utf8"),
        },
        createdByUserId: actor.userId,
      });

      this.circuitBreaker.recordSuccess(input.teamId);

      const event = this.buildCloudEvent(
        `team/${created.teamId}/export/${created.id}`,
        {
          featureId: PDF_EXPORT_FEATURE_ID,
          action: "created",
          teamId: created.teamId,
          jobId: created.id,
          documentId: created.documentId,
          templateKey: created.templateKey,
          format: created.format,
          artifactSha256: created.artifactSha256,
          status: created.status,
          version: created.version,
          auditChecksum: created.auditChecksum,
          actorUserId: actor.userId,
        },
      );

      return {
        job: created,
        deduplicated: false,
        degraded: created.status === "DEGRADED",
        event,
      };
    } catch (err) {
      if (
        err instanceof EnvConfigError ||
        err instanceof PdfExportServiceError
      ) {
        throw err;
      }
      if (isUniqueConstraintError(err)) {
        const replayed = await this.repository.findByIdempotencyKey(
          input.teamId,
          input.idempotencyKey,
        );
        if (replayed) {
          this.circuitBreaker.recordSuccess(input.teamId);
          const event = this.buildCloudEvent(
            `team/${replayed.teamId}/export/${replayed.id}`,
            {
              featureId: PDF_EXPORT_FEATURE_ID,
              action: "deduplicated",
              teamId: replayed.teamId,
              jobId: replayed.id,
              documentId: replayed.documentId,
              templateKey: replayed.templateKey,
              format: replayed.format,
              artifactSha256: replayed.artifactSha256,
              status: replayed.status,
              version: replayed.version,
              auditChecksum: replayed.auditChecksum,
              actorUserId: actor.userId,
            },
          );
          return {
            job: replayed,
            deduplicated: true,
            degraded: replayed.status === "DEGRADED",
            event,
          };
        }
      }
      this.circuitBreaker.recordFailure(input.teamId, this.now());
      throw new PdfExportServiceError(
        503,
        "STORAGE_UNAVAILABLE",
        "Unable to persist document export job.",
      );
    }
  }

  public async updateExportJob(
    actor: AuthenticatedTeamContext,
    input: UpdateExportJobInput,
  ): Promise<ExportJobMutationResult> {
    this.assertTenantIsolation(actor, input.teamId);
    this.enforceRateLimit(input.teamId);

    if (this.circuitBreaker.isOpen(input.teamId, this.now())) {
      throw new PdfExportServiceError(
        503,
        "CIRCUIT_BREAKER_OPEN",
        "Document export storage is temporarily degraded. Please retry shortly.",
      );
    }

    try {
      const existing = await this.repository.findById(input.teamId, input.id);
      if (!existing) {
        throw new PdfExportServiceError(
          404,
          "EXPORT_JOB_NOT_FOUND",
          `Export job "${input.id}" was not found for team "${input.teamId}".`,
        );
      }

      if (existing.version !== input.expectedVersion) {
        throw new PdfExportServiceError(
          409,
          "OPTIMISTIC_LOCK_CONFLICT",
          `Version conflict: expected version ${input.expectedVersion}, current version is ${existing.version}.`,
          {
            details: {
              expectedVersion: input.expectedVersion,
              currentVersion: existing.version,
            },
          },
        );
      }

      const nextVersion = existing.version + 1;
      const nextAuditChecksum = computeAuditChecksum(
        {
          teamId: existing.teamId,
          idempotencyKey: existing.idempotencyKey,
          documentId: existing.documentId,
          templateKey: existing.templateKey,
          format: existing.format,
          artifactSha256: existing.artifactSha256,
          status: input.status,
          version: nextVersion,
        },
        this.signingSecret,
      );

      const nextPayloadJson: Record<string, unknown> = {
        ...existing.payloadJson,
        ...(input.metadata ? { metadata: input.metadata } : {}),
        lastUpdatedByUserId: actor.userId,
      };

      const updated = await this.repository.updateWithOptimisticLock({
        teamId: input.teamId,
        id: input.id,
        expectedVersion: input.expectedVersion,
        status: input.status,
        renderMs: input.renderMs,
        auditChecksum: nextAuditChecksum,
        payloadJson: nextPayloadJson,
      });

      if (!updated) {
        throw new PdfExportServiceError(
          409,
          "OPTIMISTIC_LOCK_CONFLICT",
          `Concurrent update detected for export job "${input.id}".`,
        );
      }

      this.circuitBreaker.recordSuccess(input.teamId);

      const event = this.buildCloudEvent(
        `team/${updated.teamId}/export/${updated.id}`,
        {
          featureId: PDF_EXPORT_FEATURE_ID,
          action: "updated",
          teamId: updated.teamId,
          jobId: updated.id,
          documentId: updated.documentId,
          templateKey: updated.templateKey,
          format: updated.format,
          artifactSha256: updated.artifactSha256,
          status: updated.status,
          version: updated.version,
          auditChecksum: updated.auditChecksum,
          actorUserId: actor.userId,
        },
      );

      return {
        job: updated,
        deduplicated: false,
        degraded: updated.status === "DEGRADED",
        event,
      };
    } catch (err) {
      if (
        err instanceof EnvConfigError ||
        err instanceof PdfExportServiceError
      ) {
        throw err;
      }
      this.circuitBreaker.recordFailure(input.teamId, this.now());
      throw new PdfExportServiceError(
        503,
        "STORAGE_UNAVAILABLE",
        "Unable to update document export job.",
      );
    }
  }

  public async deleteExportJob(
    actor: AuthenticatedTeamContext,
    input: DeleteExportJobInput,
  ): Promise<ExportJobDeleteResult> {
    this.assertTenantIsolation(actor, input.teamId);
    this.enforceRateLimit(input.teamId);

    if (this.circuitBreaker.isOpen(input.teamId, this.now())) {
      throw new PdfExportServiceError(
        503,
        "CIRCUIT_BREAKER_OPEN",
        "Document export storage is temporarily degraded. Please retry shortly.",
      );
    }

    try {
      const deleted = await this.repository.deleteById(input.teamId, input.id);
      if (!deleted) {
        throw new PdfExportServiceError(
          404,
          "EXPORT_JOB_NOT_FOUND",
          `Export job "${input.id}" was not found for team "${input.teamId}".`,
        );
      }

      this.circuitBreaker.recordSuccess(input.teamId);

      const event = this.buildCloudEvent(
        `team/${input.teamId}/export/${input.id}`,
        {
          featureId: PDF_EXPORT_FEATURE_ID,
          action: "deleted",
          teamId: input.teamId,
          jobId: input.id,
          actorUserId: actor.userId,
        },
      );

      return {
        deleted: true,
        id: input.id,
        teamId: input.teamId,
        event,
      };
    } catch (err) {
      if (
        err instanceof EnvConfigError ||
        err instanceof PdfExportServiceError
      ) {
        throw err;
      }
      this.circuitBreaker.recordFailure(input.teamId, this.now());
      throw new PdfExportServiceError(
        503,
        "STORAGE_UNAVAILABLE",
        "Unable to delete document export job.",
      );
    }
  }
}

let defaultServiceSingleton: PdfExportService | null = null;

export function getDefaultPdfExportService(): PdfExportService {
  if (!defaultServiceSingleton) {
    defaultServiceSingleton = new PdfExportService();
  }
  return defaultServiceSingleton;
}
