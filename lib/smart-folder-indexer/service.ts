import {
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  createCloudEvent,
} from "@/lib/api/v2/docusend-env";

import { computeAuditChecksum } from "./crypto";
import {
  PrismaSmartFolderIndexerRepository,
  type SmartFolderIndexerRepository,
} from "./repository";
import {
  type CreateIndexBatchInput,
  EVENT_SOURCE,
  EVENT_TYPE,
  FEATURE_ID,
  type IndexBatchStatus,
  type ListIndexBatchesInput,
  type NumberedIndexTree,
  type NumberedTreeEntry,
  type NumberedTreeFolder,
  SLA_MAX_SECS_PER_500_FILES,
  type SmartFolderIndexBatchRecord,
  SmartFolderIndexerError,
  type UnstructuredFileInput,
  type UpdateIndexBatchStatusInput,
} from "./types";

interface CategoryRule {
  index: number;
  name: string;
  keywords: string[];
}

export const MA_CATEGORY_RULES: CategoryRule[] = [
  {
    index: 1,
    name: "Corporate",
    keywords: [
      "charter",
      "bylaws",
      "incorporation",
      "minutes",
      "board",
      "cap table",
      "captable",
      "shareholder",
      "equity",
      "articles",
    ],
  },
  {
    index: 2,
    name: "Financial",
    keywords: [
      "financial",
      "audit",
      "balance sheet",
      "income",
      "p&l",
      "cash flow",
      "forecast",
      "budget",
      "invoice",
      "tax",
      "q1",
      "q2",
      "q3",
      "q4",
      "fy2",
    ],
  },
  {
    index: 3,
    name: "Legal & Contracts",
    keywords: [
      "contract",
      "agreement",
      "nda",
      "msa",
      "sow",
      "amendment",
      "litigation",
      "settlement",
      "lease",
      "policy",
      "terms",
      "compliance",
    ],
  },
  {
    index: 4,
    name: "Human Resources",
    keywords: [
      "hr",
      "employment",
      "offer",
      "payroll",
      "benefits",
      "org chart",
      "compensation",
      "option",
      "handbook",
    ],
  },
  {
    index: 5,
    name: "Intellectual Property",
    keywords: [
      "ip",
      "patent",
      "trademark",
      "copyright",
      "license",
      "software",
      "assignment",
    ],
  },
  {
    index: 6,
    name: "Commercial & Operations",
    keywords: [
      "customer",
      "vendor",
      "supplier",
      "sales",
      "pipeline",
      "operations",
      "insurance",
      "security",
      "soc2",
    ],
  },
];

export const GENERAL_CATEGORY: CategoryRule = {
  index: 7,
  name: "General",
  keywords: [],
};

const ALLOWED_STATUS_TRANSITIONS: Record<IndexBatchStatus, IndexBatchStatus[]> =
  {
    STAGED: ["PUBLISHED", "REJECTED", "DEGRADED"],
    DEGRADED: ["STAGED", "PUBLISHED", "REJECTED"],
    REJECTED: ["STAGED"],
    PUBLISHED: ["DEGRADED"],
  };

function classifyFile(file: UnstructuredFileInput): CategoryRule {
  const haystack = [
    file.categoryHint ?? "",
    file.relativePath ?? "",
    file.originalFilename,
  ]
    .join(" ")
    .toLowerCase();

  for (const rule of MA_CATEGORY_RULES) {
    if (rule.keywords.some((kw) => haystack.includes(kw))) {
      return rule;
    }
  }
  return GENERAL_CATEGORY;
}

function extractSubfolderKey(file: UnstructuredFileInput): string {
  const raw = (file.relativePath ?? "").trim();
  if (!raw) return "root";
  const parts = raw
    .split(/[\\/]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length <= 1) return "root";
  return parts.slice(0, -1).join("/").toLowerCase();
}

export function computeSlaBudgetSecs(fileCount: number): number {
  return Math.max(1, Math.ceil(fileCount / 500)) * SLA_MAX_SECS_PER_500_FILES;
}

export function buildDeterministicNumberedTree(params: {
  dataroomId: string;
  files: UnstructuredFileInput[];
  processingSecs?: number;
  nowIso?: string;
}): NumberedIndexTree {
  const { dataroomId, files, nowIso } = params;
  const slaBudgetSecs = computeSlaBudgetSecs(files.length);
  const processingSecs =
    params.processingSecs ?? Math.max(1, Math.ceil(files.length / 40));

  const classified = files.map((file) => ({
    file,
    category: classifyFile(file),
    subfolderKey: extractSubfolderKey(file),
  }));

  classified.sort((a, b) => {
    if (a.category.index !== b.category.index) {
      return a.category.index - b.category.index;
    }
    const subCmp = a.subfolderKey.localeCompare(b.subfolderKey, "en");
    if (subCmp !== 0) return subCmp;
    return a.file.originalFilename.localeCompare(b.file.originalFilename, "en");
  });

  const categorySubfolders = new Map<number, Map<string, number>>();
  const categoryFileCounts = new Map<number, { name: string; count: number }>();
  const subfolderFileCounters = new Map<string, number>();

  const entries: NumberedTreeEntry[] = classified.map((item) => {
    const cIdx = item.category.index;
    let subMap = categorySubfolders.get(cIdx);
    if (!subMap) {
      subMap = new Map<string, number>();
      categorySubfolders.set(cIdx, subMap);
    }
    let sIdx = subMap.get(item.subfolderKey);
    if (sIdx === undefined) {
      sIdx = subMap.size + 1;
      subMap.set(item.subfolderKey, sIdx);
    }

    const counterKey = `${cIdx}.${sIdx}`;
    const fIdx = (subfolderFileCounters.get(counterKey) ?? 0) + 1;
    subfolderFileCounters.set(counterKey, fIdx);

    const existingCat = categoryFileCounts.get(cIdx);
    if (existingCat) {
      existingCat.count += 1;
    } else {
      categoryFileCounts.set(cIdx, { name: item.category.name, count: 1 });
    }

    const indexNumber = `${cIdx}.${sIdx}.${fIdx}`;
    const folderPath = `${cIdx} ${item.category.name}/${cIdx}.${sIdx}`;

    return {
      indexNumber,
      category: item.category.name,
      categoryIndex: cIdx,
      subfolderIndex: sIdx,
      fileIndex: fIdx,
      folderPath,
      originalFilename: item.file.originalFilename,
      displayName: `${indexNumber} ${item.file.originalFilename}`,
      ...(item.file.mimeType ? { mimeType: item.file.mimeType } : {}),
      ...(item.file.sizeBytes !== undefined
        ? { sizeBytes: item.file.sizeBytes }
        : {}),
    };
  });

  const folders: NumberedTreeFolder[] = Array.from(categoryFileCounts.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([index, info]) => ({
      indexNumber: String(index),
      name: info.name,
      fileCount: info.count,
    }));

  const preservedOriginalFilenames = entries.every((entry, idx) =>
    classified[idx]
      ? entry.originalFilename === classified[idx].file.originalFilename
      : false,
  );

  return {
    featureId: FEATURE_ID,
    dataroomId,
    folders,
    entries,
    totalFiles: entries.length,
    preservedOriginalFilenames,
    slaBudgetSecs,
    processingSecs,
    slaCompliant: processingSecs < slaBudgetSecs,
    generatedAt: nowIso ?? new Date().toISOString(),
  };
}

export interface SmartFolderIndexerServiceOptions {
  repository?: SmartFolderIndexerRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
}

export class SmartFolderIndexerService {
  private readonly repository: SmartFolderIndexerRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;

  constructor(options: SmartFolderIndexerServiceOptions = {}) {
    this.repository =
      options.repository ?? new PrismaSmartFolderIndexerRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options.signingSecret;
  }

  private assertResilience(teamId: string): void {
    if (this.circuitBreaker.isOpen(teamId)) {
      throw new SmartFolderIndexerError(
        503,
        "CIRCUIT_OPEN",
        "Smart folder indexer is temporarily unavailable due to repeated failures.",
      );
    }
    const rate = this.rateLimiter.consume(teamId, 1);
    if (!rate.allowed) {
      throw new SmartFolderIndexerError(
        429,
        "RATE_LIMITED",
        "Rate limit exceeded for smart folder indexer.",
        rate.retryAfterSec,
      );
    }
  }

  private async runWithBreaker<T>(
    teamId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    try {
      const result = await fn();
      this.circuitBreaker.recordSuccess(teamId);
      return result;
    } catch (err) {
      if (!(err instanceof SmartFolderIndexerError && err.httpStatus < 500)) {
        this.circuitBreaker.recordFailure(teamId);
      }
      throw err;
    }
  }

  async listBatches(
    input: ListIndexBatchesInput,
  ): Promise<SmartFolderIndexBatchRecord[]> {
    this.assertResilience(input.teamId);
    return this.runWithBreaker(input.teamId, () => this.repository.list(input));
  }

  async createBatch(input: CreateIndexBatchInput): Promise<{
    record: SmartFolderIndexBatchRecord;
    deduplicated: boolean;
  }> {
    this.assertResilience(input.teamId);

    return this.runWithBreaker(input.teamId, async () => {
      const existing = await this.repository.findByIdempotencyKey(
        input.teamId,
        input.idempotencyKey,
      );
      if (existing) {
        return { record: existing, deduplicated: true };
      }

      const numberedTree = buildDeterministicNumberedTree({
        dataroomId: input.dataroomId,
        files: input.files,
        processingSecs: input.processingSecs,
      });

      const initialStatus: IndexBatchStatus = numberedTree.slaCompliant
        ? "STAGED"
        : "DEGRADED";

      const event = createCloudEvent({
        type: EVENT_TYPE,
        source: EVENT_SOURCE,
        subject: `dataroom/${input.dataroomId}`,
        data: {
          featureId: FEATURE_ID,
          teamId: input.teamId,
          dataroomId: input.dataroomId,
          idempotencyKey: input.idempotencyKey,
          fileCount: numberedTree.totalFiles,
          status: initialStatus,
          slaCompliant: numberedTree.slaCompliant,
          processingSecs: numberedTree.processingSecs,
          slaBudgetSecs: numberedTree.slaBudgetSecs,
          previewMode: true,
        },
      });

      const payloadJson: Record<string, unknown> = {
        featureId: FEATURE_ID,
        previewRequired: true,
        preservedOriginalFilenames: numberedTree.preservedOriginalFilenames,
        slaCompliant: numberedTree.slaCompliant,
        slaBudgetSecs: numberedTree.slaBudgetSecs,
        event,
      };

      const auditChecksum = computeAuditChecksum(
        {
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          dataroomId: input.dataroomId,
          fileCount: numberedTree.totalFiles,
          status: initialStatus,
          version: 1,
          numberedTreeJson: numberedTree,
        },
        this.signingSecret,
      );

      const record = await this.repository.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        dataroomId: input.dataroomId,
        fileCount: numberedTree.totalFiles,
        numberedTreeJson: numberedTree,
        processingSecs: numberedTree.processingSecs,
        status: initialStatus,
        version: 1,
        auditChecksum,
        payloadJson,
        createdByUserId: input.createdByUserId,
      });

      return { record, deduplicated: false };
    });
  }

  async updateBatchStatus(
    input: UpdateIndexBatchStatusInput,
  ): Promise<SmartFolderIndexBatchRecord> {
    this.assertResilience(input.teamId);

    return this.runWithBreaker(input.teamId, async () => {
      const existing = await this.repository.findById(input.teamId, input.id);
      if (!existing) {
        throw new SmartFolderIndexerError(
          404,
          "NOT_FOUND",
          "Smart folder index batch not found for this team.",
        );
      }

      if (existing.version !== input.expectedVersion) {
        throw new SmartFolderIndexerError(
          409,
          "VERSION_CONFLICT",
          `Version conflict: expected ${input.expectedVersion}, current is ${existing.version}.`,
        );
      }

      const allowedNext = ALLOWED_STATUS_TRANSITIONS[existing.status] ?? [];
      if (
        existing.status !== input.status &&
        !allowedNext.includes(input.status)
      ) {
        throw new SmartFolderIndexerError(
          409,
          "INVALID_STATUS_TRANSITION",
          `Cannot transition batch from ${existing.status} to ${input.status}.`,
        );
      }

      const nextVersion = existing.version + 1;
      const event = createCloudEvent({
        type: EVENT_TYPE,
        source: EVENT_SOURCE,
        subject: `batch/${existing.id}`,
        data: {
          featureId: FEATURE_ID,
          teamId: input.teamId,
          batchId: existing.id,
          dataroomId: existing.dataroomId,
          previousStatus: existing.status,
          status: input.status,
          version: nextVersion,
          ...(input.note ? { note: input.note } : {}),
        },
      });

      const payloadJson: Record<string, unknown> = {
        ...existing.payloadJson,
        lastTransitionNote: input.note ?? null,
        lastEvent: event,
      };

      const auditChecksum = computeAuditChecksum(
        {
          teamId: existing.teamId,
          idempotencyKey: existing.idempotencyKey,
          dataroomId: existing.dataroomId,
          fileCount: existing.fileCount,
          status: input.status,
          version: nextVersion,
          numberedTreeJson: existing.numberedTreeJson,
        },
        this.signingSecret,
      );

      const updated = await this.repository.updateWithOptimisticLock({
        teamId: input.teamId,
        id: input.id,
        expectedVersion: input.expectedVersion,
        status: input.status,
        auditChecksum,
        payloadJson,
      });

      if (!updated) {
        throw new SmartFolderIndexerError(
          409,
          "VERSION_CONFLICT",
          "Concurrent modification detected while updating index batch.",
        );
      }

      return updated;
    });
  }

  async deleteBatch(teamId: string, id: string): Promise<{ deleted: true }> {
    this.assertResilience(teamId);

    return this.runWithBreaker(teamId, async () => {
      const deleted = await this.repository.delete(teamId, id);
      if (!deleted) {
        throw new SmartFolderIndexerError(
          404,
          "NOT_FOUND",
          "Smart folder index batch not found for this team.",
        );
      }
      return { deleted: true };
    });
  }
}
