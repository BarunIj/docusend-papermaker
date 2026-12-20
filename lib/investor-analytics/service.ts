import { randomUUID } from "node:crypto";

import {
  computeAnalyticsChecksum,
  hashViewerForTenant,
  verifyAnalyticsChecksum,
} from "./crypto";
import { type InvestorAnalyticsRepository } from "./repository";
import {
  InvestorAnalyticsError,
  type AnalyticsDegradedEnvelope,
  type CreateAnalyticsSessionInput,
  type InvestorAnalyticsSessionRecord,
  type InvestorPageDwellEventRecord,
  type PageHeatmapEntry,
  type RecordPageDwellInput,
} from "./types";

const MAX_SINGLE_PAGE_DWELL_MS = 3_600_000;

export class InvestorAnalyticsService {
  private readonly repo: InvestorAnalyticsRepository;
  private readonly hmacSecret?: string;
  private readonly degradedTenants = new Set<string>();

  constructor(repo: InvestorAnalyticsRepository, hmacSecret?: string) {
    this.repo = repo;
    this.hmacSecret = hmacSecret;
  }

  setTenantDegradedMode(teamId: string, degraded: boolean): void {
    if (degraded) {
      this.degradedTenants.add(teamId);
    } else {
      this.degradedTenants.delete(teamId);
    }
  }

  isTenantDegraded(teamId: string): boolean {
    return this.degradedTenants.has(teamId);
  }

  private buildChecksumPayload(record: {
    teamId: string;
    idempotencyKey: string;
    documentId: string;
    viewerHash: string;
    totalPages: number;
    totalDwellMs: number;
    completionRate: number;
    status: string;
    version: number;
  }): Record<string, unknown> {
    return {
      teamId: record.teamId,
      idempotencyKey: record.idempotencyKey,
      documentId: record.documentId,
      viewerHash: record.viewerHash,
      totalPages: record.totalPages,
      totalDwellMs: record.totalDwellMs,
      completionRate: record.completionRate,
      status: record.status,
      version: record.version,
    };
  }

  async createSession(input: CreateAnalyticsSessionInput): Promise<{
    session: InvestorAnalyticsSessionRecord;
    idempotentReplay: boolean;
    fallback?: AnalyticsDegradedEnvelope;
  }> {
    const idempotencyKey = input.idempotencyKey?.trim();
    if (!idempotencyKey) {
      throw new InvestorAnalyticsError(
        400,
        "MISSING_IDEMPOTENCY_KEY",
        "Idempotency-Key is required.",
      );
    }
    if (!input.documentId?.trim() || !input.linkId?.trim()) {
      throw new InvestorAnalyticsError(
        400,
        "INVALID_DOCUMENT_REF",
        "documentId and linkId are required.",
      );
    }
    if (!input.viewerIdentifier?.trim()) {
      throw new InvestorAnalyticsError(
        400,
        "MISSING_VIEWER_ID",
        "viewerIdentifier is required.",
      );
    }
    if (!Number.isInteger(input.totalPages) || input.totalPages < 1) {
      throw new InvestorAnalyticsError(
        400,
        "INVALID_TOTAL_PAGES",
        "totalPages must be a positive integer.",
      );
    }

    const existing = await this.repo.findByIdempotencyKey(
      input.teamId,
      idempotencyKey,
    );
    if (existing) {
      return { session: existing, idempotentReplay: true };
    }

    const viewerHash = hashViewerForTenant(
      input.teamId,
      input.viewerIdentifier,
    );
    const degraded = this.isTenantDegraded(input.teamId);
    const status = degraded ? "DEGRADED_FALLBACK" : "ACTIVE";
    const auditChecksum = computeAnalyticsChecksum(
      this.buildChecksumPayload({
        teamId: input.teamId,
        idempotencyKey,
        documentId: input.documentId.trim(),
        viewerHash,
        totalPages: input.totalPages,
        totalDwellMs: 0,
        completionRate: 0,
        status,
        version: 1,
      }),
      this.hmacSecret,
    );

    const session = await this.repo.createSession({
      teamId: input.teamId,
      idempotencyKey,
      documentId: input.documentId.trim(),
      linkId: input.linkId.trim(),
      viewerHash,
      totalPages: input.totalPages,
      totalDwellMs: 0,
      completionRate: 0,
      status,
      version: 1,
      auditChecksum,
      payloadJson: { degradedFallbackUsed: degraded },
      createdByUserId: input.createdByUserId,
    });

    if (degraded) {
      return {
        session,
        idempotentReplay: false,
        fallback: {
          code: "OWN03_PROVIDER_UNAVAILABLE",
          retryable: true,
          degraded_fallback_used: true,
          correlation_id: randomUUID(),
        },
      };
    }

    return { session, idempotentReplay: false };
  }

  async listSessions(
    teamId: string,
    documentId?: string,
  ): Promise<InvestorAnalyticsSessionRecord[]> {
    return this.repo.listSessions(teamId, documentId);
  }

  async getSession(
    teamId: string,
    sessionId: string,
  ): Promise<InvestorAnalyticsSessionRecord> {
    const session = await this.repo.getSession(teamId, sessionId);
    if (!session) {
      throw new InvestorAnalyticsError(
        404,
        "SESSION_NOT_FOUND",
        "Investor analytics session not found for this team.",
      );
    }
    return session;
  }

  verifySessionIntegrity(session: InvestorAnalyticsSessionRecord): boolean {
    return verifyAnalyticsChecksum(
      this.buildChecksumPayload(session),
      session.auditChecksum,
      this.hmacSecret,
    );
  }

  async recordPageDwell(input: RecordPageDwellInput): Promise<{
    session: InvestorAnalyticsSessionRecord;
    event: InvestorPageDwellEventRecord;
  }> {
    const startedAt = Date.now();
    const session = await this.getSession(input.teamId, input.sessionId);

    if (
      !Number.isInteger(input.pageNumber) ||
      input.pageNumber < 1 ||
      input.pageNumber > session.totalPages
    ) {
      throw new InvestorAnalyticsError(
        400,
        "INVALID_PAGE_NUMBER",
        `pageNumber must be between 1 and ${session.totalPages}.`,
      );
    }
    if (
      !Number.isFinite(input.enteredAtMs) ||
      !Number.isFinite(input.exitedAtMs) ||
      input.exitedAtMs < input.enteredAtMs
    ) {
      throw new InvestorAnalyticsError(
        400,
        "INVALID_DWELL_INTERVAL",
        "exitedAtMs must be >= enteredAtMs.",
      );
    }

    const dwellMs = Math.min(
      MAX_SINGLE_PAGE_DWELL_MS,
      Math.round(input.exitedAtMs - input.enteredAtMs),
    );
    const serverLatency = Math.max(0, Date.now() - startedAt);

    const existingEvents = await this.repo.listPageEvents(
      input.teamId,
      session.id,
    );
    const uniquePages = new Set(existingEvents.map((e) => e.pageNumber));
    uniquePages.add(input.pageNumber);
    const completionRate = Number(
      (uniquePages.size / session.totalPages).toFixed(4),
    );
    const totalDwellMs = session.totalDwellMs + dwellMs;
    const nextStatus = completionRate >= 1 ? "COMPLETED" : session.status;
    const nextVersion = input.expectedVersion + 1;

    const nextChecksum = computeAnalyticsChecksum(
      this.buildChecksumPayload({
        teamId: session.teamId,
        idempotencyKey: session.idempotencyKey,
        documentId: session.documentId,
        viewerHash: session.viewerHash,
        totalPages: session.totalPages,
        totalDwellMs,
        completionRate,
        status: nextStatus,
        version: nextVersion,
      }),
      this.hmacSecret,
    );

    const updated = await this.repo.updateSessionWithVersion({
      teamId: input.teamId,
      sessionId: session.id,
      expectedVersion: input.expectedVersion,
      totalDwellMs,
      completionRate,
      status: nextStatus,
      auditChecksum: nextChecksum,
    });

    if (!updated) {
      throw new InvestorAnalyticsError(
        409,
        "VERSION_CONFLICT",
        "Analytics session was modified concurrently; retry with latest version.",
      );
    }

    const eventChecksum = computeAnalyticsChecksum(
      {
        teamId: input.teamId,
        sessionId: session.id,
        pageNumber: input.pageNumber,
        dwellMs,
        serverLatency,
      },
      this.hmacSecret,
    );

    const event = await this.repo.appendPageEvent({
      teamId: input.teamId,
      sessionId: session.id,
      pageNumber: input.pageNumber,
      dwellMs,
      serverLatency,
      auditChecksum: eventChecksum,
    });

    return { session: updated, event };
  }

  async getPageHeatmap(
    teamId: string,
    sessionId: string,
  ): Promise<PageHeatmapEntry[]> {
    await this.getSession(teamId, sessionId);
    const events = await this.repo.listPageEvents(teamId, sessionId);
    const byPage = new Map<number, PageHeatmapEntry>();
    for (const ev of events) {
      const curr = byPage.get(ev.pageNumber) ?? {
        pageNumber: ev.pageNumber,
        totalDwellMs: 0,
        visitCount: 0,
      };
      curr.totalDwellMs += ev.dwellMs;
      curr.visitCount += 1;
      byPage.set(ev.pageNumber, curr);
    }
    return Array.from(byPage.values()).sort(
      (a, b) => a.pageNumber - b.pageNumber,
    );
  }

  async deleteSession(
    teamId: string,
    sessionId: string,
  ): Promise<{ deleted: true }> {
    const deleted = await this.repo.deleteSessionCascade(teamId, sessionId);
    if (!deleted) {
      throw new InvestorAnalyticsError(
        404,
        "SESSION_NOT_FOUND",
        "Investor analytics session not found for this team.",
      );
    }
    return { deleted: true };
  }
}
