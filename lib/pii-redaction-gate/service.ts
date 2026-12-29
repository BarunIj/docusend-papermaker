import {
  type CloudEventEnvelope,
  createCloudEvent,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import { computeAuditChecksum } from "./crypto";
import type { PiiRedactionGateRepository } from "./repository";
import {
  type CreateScanInput,
  type ListScansInput,
  PII_REDACTION_GATE_EVENT_SOURCE,
  PII_REDACTION_GATE_EVENT_TYPE,
  PII_REDACTION_GATE_FEATURE_ID,
  type PiiFinding,
  type PiiFindingCategory,
  PiiRedactionGateError,
  type PiiRedactionGateRecord,
  type PiiRedactionGateStatus,
  type UpdateScanStatusInput,
} from "./types";

const SSN_REGEX = /\b\d{3}-\d{2}-\d{4}\b/g;
const EMAIL_REGEX = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const PAYMENT_CARD_REGEX = /\b(?:\d[ -]*?){13,19}\b/g;

const MNPI_KEYWORDS: readonly string[] = [
  "material non-public",
  "material nonpublic",
  "mnpi",
  "insider trading",
  "pre-announcement",
  "unannounced merger",
  "unannounced acquisition",
  "confidential earnings",
  "embargoed guidance",
  "non-public financials",
];

function maskValue(category: PiiFindingCategory, raw: string): string {
  const trimmed = raw.trim();
  if (category === "SSN") {
    return `***-**-${trimmed.slice(-4)}`;
  }
  if (category === "EMAIL") {
    const [local, domain] = trimmed.split("@");
    const visible = local ? local.slice(0, 1) : "*";
    return `${visible}***@${domain ?? "***"}`;
  }
  if (category === "PAYMENT_CARD") {
    const digits = trimmed.replace(/\D/g, "");
    return `****-****-****-${digits.slice(-4)}`;
  }
  return `[MNPI:${trimmed.toLowerCase()}]`;
}

function luhnCheck(rawDigits: string): boolean {
  const digits = rawDigits.replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = Number.parseInt(digits[i] ?? "0", 10);
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

export function scanContentForPiiAndMnpi(
  content: string,
  allowlist: string[] = [],
): PiiFinding[] {
  const normalizedAllowlist = new Set(
    allowlist.map((entry) => entry.trim().toLowerCase()).filter(Boolean),
  );
  const findings: PiiFinding[] = [];
  let seq = 1;

  const isAllowlisted = (
    raw: string,
    category: PiiFindingCategory,
  ): boolean => {
    const lower = raw.trim().toLowerCase();
    const digitsOnly = lower.replace(/\D/g, "");
    return (
      normalizedAllowlist.has(lower) ||
      (digitsOnly.length > 0 && normalizedAllowlist.has(digitsOnly)) ||
      normalizedAllowlist.has(category.toLowerCase())
    );
  };

  for (const match of content.matchAll(SSN_REGEX)) {
    const raw = match[0];
    const startIndex = match.index ?? 0;
    const allowlisted = isAllowlisted(raw, "SSN");
    findings.push({
      id: `f54-finding-${seq++}`,
      category: "SSN",
      ruleId: "PII_SSN_DASHED",
      maskedMatch: maskValue("SSN", raw),
      startIndex,
      endIndex: startIndex + raw.length,
      allowlisted,
      reason: allowlisted ? "Matched allowlist entry" : undefined,
    });
  }

  for (const match of content.matchAll(EMAIL_REGEX)) {
    const raw = match[0];
    const startIndex = match.index ?? 0;
    const allowlisted = isAllowlisted(raw, "EMAIL");
    findings.push({
      id: `f54-finding-${seq++}`,
      category: "EMAIL",
      ruleId: "PII_EMAIL_ADDRESS",
      maskedMatch: maskValue("EMAIL", raw),
      startIndex,
      endIndex: startIndex + raw.length,
      allowlisted,
      reason: allowlisted ? "Matched allowlist entry" : undefined,
    });
  }

  for (const match of content.matchAll(PAYMENT_CARD_REGEX)) {
    const raw = match[0];
    const digits = raw.replace(/\D/g, "");
    if (!luhnCheck(digits)) continue;
    const startIndex = match.index ?? 0;
    const allowlisted = isAllowlisted(raw, "PAYMENT_CARD");
    findings.push({
      id: `f54-finding-${seq++}`,
      category: "PAYMENT_CARD",
      ruleId: "PII_PAYMENT_CARD_LUHN",
      maskedMatch: maskValue("PAYMENT_CARD", raw),
      startIndex,
      endIndex: startIndex + raw.length,
      allowlisted,
      reason: allowlisted ? "Matched allowlist entry" : undefined,
    });
  }

  const lowerContent = content.toLowerCase();
  for (const keyword of MNPI_KEYWORDS) {
    let searchFrom = 0;
    while (searchFrom < lowerContent.length) {
      const idx = lowerContent.indexOf(keyword, searchFrom);
      if (idx === -1) break;
      const allowlisted = isAllowlisted(keyword, "MNPI");
      findings.push({
        id: `f54-finding-${seq++}`,
        category: "MNPI",
        ruleId: "MNPI_KEYWORD_MATCH",
        maskedMatch: maskValue("MNPI", keyword),
        startIndex: idx,
        endIndex: idx + keyword.length,
        allowlisted,
        reason: allowlisted ? "Matched allowlist entry" : undefined,
      });
      searchFrom = idx + keyword.length;
    }
  }

  return findings;
}

export function deriveGateStatus(
  findings: PiiFinding[],
): PiiRedactionGateStatus {
  const hasBlockingFinding = findings.some((finding) => !finding.allowlisted);
  return hasBlockingFinding ? "BLOCKED" : "APPROVED";
}

export interface PiiRedactionGateServiceOptions {
  repository: PiiRedactionGateRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
}

export interface ScanOperationResult {
  record: PiiRedactionGateRecord;
  deduplicated: boolean;
  event: CloudEventEnvelope<Record<string, unknown>>;
}

export class PiiRedactionGateService {
  private readonly repository: PiiRedactionGateRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;

  constructor(options: PiiRedactionGateServiceOptions) {
    this.repository = options.repository;
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options.signingSecret;
  }

  private assertResilience(teamId: string): void {
    const rate = this.rateLimiter.consume(teamId, 1);
    if (!rate.allowed) {
      throw new PiiRedactionGateError(
        429,
        "RATE_LIMITED",
        `Rate limit exceeded for team ${teamId}. Retry in ${rate.retryAfterSec}s.`,
        rate.retryAfterSec,
      );
    }
    if (this.circuitBreaker.isOpen(teamId)) {
      throw new PiiRedactionGateError(
        503,
        "CIRCUIT_OPEN",
        `Circuit breaker is open for team ${teamId} due to repeated upstream failures.`,
      );
    }
  }

  private buildCloudEvent(
    action:
      "scan.created" | "scan.deduplicated" | "scan.updated" | "scan.deleted",
    record: PiiRedactionGateRecord,
  ): CloudEventEnvelope<Record<string, unknown>> {
    return createCloudEvent({
      type: PII_REDACTION_GATE_EVENT_TYPE,
      source: PII_REDACTION_GATE_EVENT_SOURCE,
      subject: `${record.teamId}/${record.documentId}/${record.id}`,
      data: {
        featureId: PII_REDACTION_GATE_FEATURE_ID,
        action,
        id: record.id,
        teamId: record.teamId,
        documentId: record.documentId,
        idempotencyKey: record.idempotencyKey,
        findingsCount: record.findingsCount,
        status: record.status,
        version: record.version,
        auditChecksum: record.auditChecksum,
      },
    });
  }

  async listScans(
    teamId: string,
    input: ListScansInput = {},
  ): Promise<PiiRedactionGateRecord[]> {
    this.assertResilience(teamId);
    try {
      const records = await this.repository.list(teamId, input);
      this.circuitBreaker.recordSuccess(teamId);
      return records;
    } catch (error) {
      this.circuitBreaker.recordFailure(teamId);
      throw error;
    }
  }

  async createScan(
    teamId: string,
    userId: string,
    input: CreateScanInput,
  ): Promise<ScanOperationResult> {
    this.assertResilience(teamId);
    try {
      const existing = await this.repository.findByTeamAndIdempotencyKey(
        teamId,
        input.idempotencyKey,
      );
      if (existing) {
        this.circuitBreaker.recordSuccess(teamId);
        return {
          record: existing,
          deduplicated: true,
          event: this.buildCloudEvent("scan.deduplicated", existing),
        };
      }

      const findings = scanContentForPiiAndMnpi(input.content, input.allowlist);
      const status = deriveGateStatus(findings);
      const version = 1;
      const auditChecksum = computeAuditChecksum(
        {
          featureId: PII_REDACTION_GATE_FEATURE_ID,
          teamId,
          documentId: input.documentId,
          idempotencyKey: input.idempotencyKey,
          findingsCount: findings.length,
          status,
          version,
          createdByUserId: userId,
        },
        this.signingSecret,
      );

      const payloadJson: Record<string, unknown> = {
        featureId: PII_REDACTION_GATE_FEATURE_ID,
        allowlistCount: input.allowlist?.length ?? 0,
        blockedFindingsCount: findings.filter((f) => !f.allowlisted).length,
        allowlistedFindingsCount: findings.filter((f) => f.allowlisted).length,
        metadata: input.metadata ?? {},
      };

      const created = await this.repository.create({
        teamId,
        idempotencyKey: input.idempotencyKey,
        documentId: input.documentId,
        findingsCount: findings.length,
        findingsJson: findings,
        status,
        version,
        auditChecksum,
        payloadJson,
        createdByUserId: userId,
      });

      this.circuitBreaker.recordSuccess(teamId);
      return {
        record: created,
        deduplicated: false,
        event: this.buildCloudEvent("scan.created", created),
      };
    } catch (error) {
      if (!(error instanceof PiiRedactionGateError)) {
        this.circuitBreaker.recordFailure(teamId);
      }
      throw error;
    }
  }

  async updateScanStatus(
    teamId: string,
    actorUserId: string,
    input: UpdateScanStatusInput,
  ): Promise<ScanOperationResult> {
    this.assertResilience(teamId);
    try {
      const existing = await this.repository.findById(teamId, input.id);
      if (!existing) {
        throw new PiiRedactionGateError(
          404,
          "SCAN_NOT_FOUND",
          `Scan ${input.id} not found for team ${teamId}.`,
        );
      }

      if (existing.version !== input.expectedVersion) {
        throw new PiiRedactionGateError(
          409,
          "OPTIMISTIC_LOCK_CONFLICT",
          `Version mismatch for scan ${input.id}: expected ${input.expectedVersion}, found ${existing.version}.`,
        );
      }

      const nextVersion = existing.version + 1;
      const auditChecksum = computeAuditChecksum(
        {
          featureId: PII_REDACTION_GATE_FEATURE_ID,
          teamId,
          documentId: existing.documentId,
          idempotencyKey: existing.idempotencyKey,
          findingsCount: existing.findingsCount,
          status: input.status,
          version: nextVersion,
          createdByUserId: existing.createdByUserId,
        },
        this.signingSecret,
      );

      const nextPayload: Record<string, unknown> = {
        ...existing.payloadJson,
        lastUpdatedByUserId: actorUserId,
        lastStatusReason: input.reason ?? null,
      };

      const updated = await this.repository.updateWithVersion(
        teamId,
        input.id,
        input.expectedVersion,
        {
          status: input.status,
          version: nextVersion,
          auditChecksum,
          payloadJson: nextPayload,
        },
      );

      if (!updated) {
        throw new PiiRedactionGateError(
          409,
          "OPTIMISTIC_LOCK_CONFLICT",
          `Concurrent modification detected for scan ${input.id}.`,
        );
      }

      this.circuitBreaker.recordSuccess(teamId);
      return {
        record: updated,
        deduplicated: false,
        event: this.buildCloudEvent("scan.updated", updated),
      };
    } catch (error) {
      if (!(error instanceof PiiRedactionGateError)) {
        this.circuitBreaker.recordFailure(teamId);
      }
      throw error;
    }
  }

  async deleteScan(
    teamId: string,
    id: string,
  ): Promise<{
    deleted: true;
    id: string;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.assertResilience(teamId);
    try {
      const existing = await this.repository.findById(teamId, id);
      if (!existing) {
        throw new PiiRedactionGateError(
          404,
          "SCAN_NOT_FOUND",
          `Scan ${id} not found for team ${teamId}.`,
        );
      }
      const deleted = await this.repository.delete(teamId, id);
      if (!deleted) {
        throw new PiiRedactionGateError(
          404,
          "SCAN_NOT_FOUND",
          `Scan ${id} could not be deleted for team ${teamId}.`,
        );
      }
      this.circuitBreaker.recordSuccess(teamId);
      return {
        deleted: true,
        id,
        event: this.buildCloudEvent("scan.deleted", existing),
      };
    } catch (error) {
      if (!(error instanceof PiiRedactionGateError)) {
        this.circuitBreaker.recordFailure(teamId);
      }
      throw error;
    }
  }
}
