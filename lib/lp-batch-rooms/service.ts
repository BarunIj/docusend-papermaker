import {
  buildWatermarkText,
  computeManifestChecksum,
  computeUsageEventHash,
  generateId,
  resolveSigningSecret,
  timingSafeEqualHex,
} from "./crypto";
import {
  DEFAULT_CIRCUIT_BREAKER_FAILURE_THRESHOLD,
  DEFAULT_CIRCUIT_BREAKER_WINDOW_MS,
  DEFAULT_RATE_LIMIT_CAPACITY,
  DEFAULT_RATE_LIMIT_REFILL_PER_SECOND,
  LP_BATCH_ROOMS_SECRET_ENV_KEYS,
  LpBatchRoomError,
  MAX_LP_FANOUT_COUNT,
  type CommitFanoutServiceInput,
  type CreateDryRunServiceInput,
  type DeleteRunServiceInput,
  type FanoutRoomReceipt,
  type LpAclPermission,
  type LpAllocation,
  type LpAllocationInput,
  type LpBatchRoomRunRecord,
  type LpBatchRoomsRepository,
  type LpBatchRoomStatus,
  type LpBatchRoomUsageEventRecord,
  type LpBatchRoomUsageEventType,
  type LpCoverNote,
  type UpdateCoverNotesServiceInput,
  type VerifyDryRunServiceInput,
} from "./types";

const DEFAULT_LP_ACL: LpAclPermission[] = [
  "VIEW",
  "DOWNLOAD_WATERMARKED",
  "NO_RESHARE",
];

const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/i;

export interface RateLimitConfig {
  capacity?: number;
  refillPerSecond?: number;
}

export interface CircuitBreakerConfig {
  failureThreshold?: number;
  windowMs?: number;
}

export interface LpBatchRoomsServiceOptions {
  repository: LpBatchRoomsRepository;
  secretEnvKeys?: readonly string[];
  env?: NodeJS.ProcessEnv;
  rateLimit?: RateLimitConfig;
  circuitBreaker?: CircuitBreakerConfig;
  now?: () => number;
}

interface TokenBucketState {
  tokens: number;
  lastRefillMs: number;
}

export interface TenantHealthState {
  degraded: boolean;
  circuitState: "CLOSED" | "OPEN";
  recentFailures: number;
}

function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      fields.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

export function parseAllocationCsv(csvPayload: string): LpAllocationInput[] {
  const rawLines = csvPayload
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (rawLines.length < 2) {
    throw new LpBatchRoomError(
      400,
      "INVALID_CSV",
      "CSV payload must include a header row and at least one LP allocation row.",
    );
  }

  const headers = parseCsvLine(rawLines[0]).map((h) => h.toLowerCase());
  const required = [
    "lpid",
    "lpname",
    "lpemail",
    "attachmentfilename",
    "attachmentsha256",
  ];
  for (const col of required) {
    if (!headers.includes(col)) {
      throw new LpBatchRoomError(
        400,
        "MISSING_CSV_COLUMN",
        `CSV is missing required column "${col}".`,
        { missingColumn: col },
      );
    }
  }

  const idx = (name: string) => headers.indexOf(name);
  const lpIdIdx = idx("lpid");
  const lpNameIdx = idx("lpname");
  const lpEmailIdx = idx("lpemail");
  const fileIdx = idx("attachmentfilename");
  const shaIdx = idx("attachmentsha256");
  const k1Idx = idx("k1formref");
  const amountIdx = idx("commitmentamountusd");
  const noteSubjectIdx = idx("covernotesubject");
  const noteBodyIdx = idx("covernotebody");

  const rows: LpAllocationInput[] = [];
  for (let i = 1; i < rawLines.length; i += 1) {
    const cols = parseCsvLine(rawLines[i]);
    const lpId = cols[lpIdIdx] ?? "";
    const lpName = cols[lpNameIdx] ?? "";
    const lpEmail = cols[lpEmailIdx] ?? "";
    const attachmentFileName = cols[fileIdx] ?? "";
    const attachmentSha256 = (cols[shaIdx] ?? "").toLowerCase();

    if (
      !lpId ||
      !lpName ||
      !lpEmail ||
      !attachmentFileName ||
      !attachmentSha256
    ) {
      throw new LpBatchRoomError(
        400,
        "INVALID_CSV_ROW",
        `CSV row ${i + 1} is missing required allocation fields.`,
        { rowNumber: i + 1 },
      );
    }

    const rawAmount = amountIdx >= 0 ? cols[amountIdx] : undefined;
    const parsedAmount =
      rawAmount && rawAmount.length > 0 ? Number(rawAmount) : undefined;
    if (parsedAmount !== undefined && Number.isNaN(parsedAmount)) {
      throw new LpBatchRoomError(
        400,
        "INVALID_CSV_ROW",
        `CSV row ${i + 1} has an invalid commitmentAmountUsd value.`,
        { rowNumber: i + 1 },
      );
    }

    rows.push({
      lpId,
      lpName,
      lpEmail,
      attachmentFileName,
      attachmentSha256,
      k1FormRef: k1Idx >= 0 && cols[k1Idx] ? cols[k1Idx] : undefined,
      commitmentAmountUsd: parsedAmount,
      coverNoteSubject:
        noteSubjectIdx >= 0 && cols[noteSubjectIdx]
          ? cols[noteSubjectIdx]
          : undefined,
      coverNoteBody:
        noteBodyIdx >= 0 && cols[noteBodyIdx] ? cols[noteBodyIdx] : undefined,
    });
  }
  return rows;
}

export class LpBatchRoomsService {
  private readonly repository: LpBatchRoomsRepository;
  private readonly secretEnvKeys: readonly string[];
  private readonly env: NodeJS.ProcessEnv;
  private readonly rateLimitCapacity: number;
  private readonly rateLimitRefillPerSecond: number;
  private readonly cbThreshold: number;
  private readonly cbWindowMs: number;
  private readonly now: () => number;

  private readonly rateBuckets = new Map<string, TokenBucketState>();
  private readonly failureTimestamps = new Map<string, number[]>();
  private readonly degradedTenants = new Set<string>();

  constructor(options: LpBatchRoomsServiceOptions) {
    this.repository = options.repository;
    this.secretEnvKeys =
      options.secretEnvKeys ?? LP_BATCH_ROOMS_SECRET_ENV_KEYS;
    this.env = options.env ?? process.env;
    this.rateLimitCapacity =
      options.rateLimit?.capacity ?? DEFAULT_RATE_LIMIT_CAPACITY;
    this.rateLimitRefillPerSecond =
      options.rateLimit?.refillPerSecond ??
      DEFAULT_RATE_LIMIT_REFILL_PER_SECOND;
    this.cbThreshold =
      options.circuitBreaker?.failureThreshold ??
      DEFAULT_CIRCUIT_BREAKER_FAILURE_THRESHOLD;
    this.cbWindowMs =
      options.circuitBreaker?.windowMs ?? DEFAULT_CIRCUIT_BREAKER_WINDOW_MS;
    this.now = options.now ?? (() => Date.now());
  }

  private getSigningSecret(): string {
    return resolveSigningSecret(this.secretEnvKeys, this.env);
  }

  private checkRateLimit(teamId: string): void {
    const currentMs = this.now();
    const existing = this.rateBuckets.get(teamId) ?? {
      tokens: this.rateLimitCapacity,
      lastRefillMs: currentMs,
    };

    const elapsedSeconds = Math.max(
      0,
      (currentMs - existing.lastRefillMs) / 1000,
    );
    const refilledTokens = Math.min(
      this.rateLimitCapacity,
      existing.tokens + elapsedSeconds * this.rateLimitRefillPerSecond,
    );

    if (refilledTokens < 1) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((1 - refilledTokens) / this.rateLimitRefillPerSecond),
      );
      this.rateBuckets.set(teamId, {
        tokens: refilledTokens,
        lastRefillMs: currentMs,
      });
      throw new LpBatchRoomError(
        429,
        "RATE_LIMIT_EXCEEDED",
        "Rate limit exceeded for this team. Please retry shortly.",
        { retryAfterSeconds },
      );
    }

    this.rateBuckets.set(teamId, {
      tokens: refilledTokens - 1,
      lastRefillMs: currentMs,
    });
  }

  private pruneFailures(teamId: string): number[] {
    const cutoff = this.now() - this.cbWindowMs;
    const list = (this.failureTimestamps.get(teamId) ?? []).filter(
      (ts) => ts >= cutoff,
    );
    if (list.length === 0) {
      this.failureTimestamps.delete(teamId);
      this.degradedTenants.delete(teamId);
    } else {
      this.failureTimestamps.set(teamId, list);
    }
    return list;
  }

  private checkCircuitBreaker(teamId: string): void {
    const recent = this.pruneFailures(teamId);
    if (recent.length >= this.cbThreshold) {
      this.degradedTenants.add(teamId);
      throw new LpBatchRoomError(
        503,
        "CIRCUIT_BREAKER_OPEN",
        "LP batch room generator is temporarily degraded for this team due to repeated failures.",
        {
          recentFailures: recent.length,
          windowMs: this.cbWindowMs,
        },
      );
    }
  }

  private recordFailure(teamId: string): void {
    const recent = this.pruneFailures(teamId);
    recent.push(this.now());
    this.failureTimestamps.set(teamId, recent);
    if (recent.length >= this.cbThreshold) {
      this.degradedTenants.add(teamId);
    }
  }

  private recordSuccess(teamId: string): void {
    this.failureTimestamps.delete(teamId);
    this.degradedTenants.delete(teamId);
  }

  public getTenantHealth(teamId: string): TenantHealthState {
    const recent = this.pruneFailures(teamId);
    const isOpen = recent.length >= this.cbThreshold;
    return {
      degraded: this.degradedTenants.has(teamId) || isOpen,
      circuitState: isOpen ? "OPEN" : "CLOSED",
      recentFailures: recent.length,
    };
  }

  private async runWithResilience<T>(
    teamId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    this.checkRateLimit(teamId);
    this.checkCircuitBreaker(teamId);
    try {
      const result = await fn();
      this.recordSuccess(teamId);
      return result;
    } catch (error) {
      if (error instanceof LpBatchRoomError && error.httpStatus < 500) {
        throw error;
      }
      this.recordFailure(teamId);
      throw error;
    }
  }

  private validateAllocations(allocations: readonly LpAllocationInput[]): void {
    if (allocations.length === 0) {
      throw new LpBatchRoomError(
        400,
        "EMPTY_ALLOCATIONS",
        "At least one LP allocation is required.",
      );
    }
    if (allocations.length > MAX_LP_FANOUT_COUNT) {
      throw new LpBatchRoomError(
        422,
        "MAX_FANOUT_EXCEEDED",
        `Batch fanout cannot exceed ${MAX_LP_FANOUT_COUNT} LP rooms per run.`,
        { maxRooms: MAX_LP_FANOUT_COUNT, providedRooms: allocations.length },
      );
    }

    const seenLpIds = new Set<string>();
    const seenEmails = new Set<string>();
    const seenChecksums = new Set<string>();
    const seenFiles = new Set<string>();

    for (const allocation of allocations) {
      const lpId = allocation.lpId.trim();
      const email = allocation.lpEmail.trim().toLowerCase();
      const sha = allocation.attachmentSha256.trim().toLowerCase();
      const fileName = allocation.attachmentFileName.trim().toLowerCase();

      if (!SHA256_HEX_REGEX.test(sha)) {
        throw new LpBatchRoomError(
          422,
          "INVALID_ATTACHMENT_CHECKSUM",
          `Allocation for LP "${lpId}" has an invalid SHA-256 attachment checksum.`,
          { lpId },
        );
      }

      if (seenLpIds.has(lpId)) {
        throw new LpBatchRoomError(
          422,
          "DUPLICATE_LP_ALLOCATION",
          `Duplicate LP identifier detected: "${lpId}".`,
          { field: "lpId", value: lpId },
        );
      }
      if (seenEmails.has(email)) {
        throw new LpBatchRoomError(
          422,
          "DUPLICATE_LP_ALLOCATION",
          `Duplicate LP email detected: "${email}".`,
          { field: "lpEmail", value: email },
        );
      }
      if (seenChecksums.has(sha)) {
        throw new LpBatchRoomError(
          422,
          "DUPLICATE_LP_ALLOCATION",
          `Duplicate attachment SHA-256 detected for LP "${lpId}". Each LP must receive a unique K-1/report attachment.`,
          { field: "attachmentSha256", lpId },
        );
      }
      if (seenFiles.has(fileName)) {
        throw new LpBatchRoomError(
          422,
          "DUPLICATE_LP_ALLOCATION",
          `Duplicate attachment filename detected: "${allocation.attachmentFileName}".`,
          { field: "attachmentFileName", lpId },
        );
      }

      seenLpIds.add(lpId);
      seenEmails.add(email);
      seenChecksums.add(sha);
      seenFiles.add(fileName);
    }
  }

  private async appendLedgerEvent(params: {
    teamId: string;
    runId: string | null;
    actorId: string;
    eventType: LpBatchRoomUsageEventType;
    units: number;
    idempotencyKey: string;
    metadataJson: Record<string, unknown>;
    secret: string;
  }): Promise<LpBatchRoomUsageEventRecord> {
    const eventHash = computeUsageEventHash({
      teamId: params.teamId,
      runId: params.runId,
      actorId: params.actorId,
      eventType: params.eventType,
      units: params.units,
      idempotencyKey: params.idempotencyKey,
      metadataJson: params.metadataJson,
      secret: params.secret,
    });
    return this.repository.appendUsageEvent({
      teamId: params.teamId,
      runId: params.runId,
      actorId: params.actorId,
      eventType: params.eventType,
      units: params.units,
      idempotencyKey: params.idempotencyKey,
      eventHash,
      metadataJson: params.metadataJson,
    });
  }

  private buildAllocationsAndCoverNotes(params: {
    fundName: string;
    quarterLabel: string;
    allocations: readonly LpAllocationInput[];
    secret: string;
  }): { enriched: LpAllocation[]; coverNotes: LpCoverNote[] } {
    const generatedAt = new Date(this.now()).toISOString();
    const enriched: LpAllocation[] = [];
    const coverNotes: LpCoverNote[] = [];

    for (const raw of params.allocations) {
      const lpId = raw.lpId.trim();
      const lpName = raw.lpName.trim();
      const lpEmail = raw.lpEmail.trim().toLowerCase();
      const attachmentFileName = raw.attachmentFileName.trim();
      const attachmentSha256 = raw.attachmentSha256.trim().toLowerCase();
      const roomSlug = `${slugify(params.fundName)}-${slugify(params.quarterLabel)}-${slugify(lpId)}`;
      const watermarkText = buildWatermarkText(
        lpName,
        lpEmail,
        params.quarterLabel,
        params.secret,
      );

      enriched.push({
        lpId,
        lpName,
        lpEmail,
        attachmentFileName,
        attachmentSha256,
        k1FormRef: raw.k1FormRef?.trim(),
        commitmentAmountUsd: raw.commitmentAmountUsd,
        coverNoteSubject: raw.coverNoteSubject?.trim(),
        coverNoteBody: raw.coverNoteBody?.trim(),
        roomSlug,
        watermarkText,
        aclPermissions: [...DEFAULT_LP_ACL],
      });

      coverNotes.push({
        lpId,
        lpEmail,
        subject:
          raw.coverNoteSubject?.trim() ||
          `${params.fundName} — ${params.quarterLabel} LP Package for ${lpName}`,
        body:
          raw.coverNoteBody?.trim() ||
          `Dear ${lpName}, please find your watermarked ${params.quarterLabel} quarterly reporting package and K-1 attachment (${attachmentFileName}) enclosed.`,
        quarterLabel: params.quarterLabel,
        generatedAt,
        sourceRef: "R38",
      });
    }

    return { enriched, coverNotes };
  }

  public async createDryRun(
    input: CreateDryRunServiceInput,
  ): Promise<{ run: LpBatchRoomRunRecord; deduplicated: boolean }> {
    return this.runWithResilience(input.teamId, async () => {
      const secret = this.getSigningSecret();

      if (input.idempotencyKey) {
        const existing = await this.repository.findRunByIdempotencyKey(
          input.teamId,
          input.idempotencyKey,
        );
        if (existing) {
          return { run: existing, deduplicated: true };
        }
      }

      const rawAllocations = input.csvPayload
        ? parseAllocationCsv(input.csvPayload)
        : (input.allocations ?? []);

      this.validateAllocations(rawAllocations);

      const manifestChecksumHex = computeManifestChecksum(rawAllocations);
      const { enriched, coverNotes } = this.buildAllocationsAndCoverNotes({
        fundName: input.fundName.trim(),
        quarterLabel: input.quarterLabel.trim(),
        allocations: rawAllocations,
        secret,
      });

      const run = await this.repository.createRun({
        teamId: input.teamId,
        fundName: input.fundName.trim(),
        quarterLabel: input.quarterLabel.trim(),
        status: "DRY_RUN",
        manifestChecksumHex,
        lpCount: enriched.length,
        dryRunVerified: false,
        lpAllocationsJson: enriched,
        coverNotesJson: coverNotes,
        committedAt: null,
        idempotencyKey: input.idempotencyKey ?? null,
      });

      await this.appendLedgerEvent({
        teamId: input.teamId,
        runId: run.id,
        actorId: input.actorId,
        eventType: "DRY_RUN_CREATED",
        units: run.lpCount,
        idempotencyKey: input.idempotencyKey
          ? `dryrun:${input.idempotencyKey}`
          : generateId("evt_dry"),
        metadataJson: {
          fundName: run.fundName,
          quarterLabel: run.quarterLabel,
          manifestChecksumHex: run.manifestChecksumHex,
        },
        secret,
      });

      return { run, deduplicated: false };
    });
  }

  public async verifyDryRun(
    input: VerifyDryRunServiceInput,
  ): Promise<LpBatchRoomRunRecord> {
    return this.runWithResilience(input.teamId, async () => {
      const secret = this.getSigningSecret();
      const run = await this.repository.findRunById(input.teamId, input.runId);
      if (!run) {
        throw new LpBatchRoomError(
          404,
          "RUN_NOT_FOUND",
          `LP batch room run "${input.runId}" was not found for this team.`,
        );
      }

      if (run.status === "COMMITTED") {
        throw new LpBatchRoomError(
          409,
          "ALREADY_COMMITTED",
          "Cannot re-verify a batch room run that has already been committed.",
        );
      }

      const recomputed = computeManifestChecksum(run.lpAllocationsJson);
      if (
        !timingSafeEqualHex(
          run.manifestChecksumHex,
          input.manifestChecksumHex,
        ) ||
        !timingSafeEqualHex(recomputed, input.manifestChecksumHex)
      ) {
        throw new LpBatchRoomError(
          422,
          "CHECKSUM_MISMATCH",
          "Manifest SHA-256 checksum does not match dry-run allocations. Aborting to prevent mismatched LP K-1 attachments.",
          {
            expectedChecksumHex: run.manifestChecksumHex,
            providedChecksumHex: input.manifestChecksumHex,
          },
        );
      }

      this.validateAllocations(run.lpAllocationsJson);

      const updated = await this.repository.updateRunWithVersion(
        input.teamId,
        input.runId,
        input.expectedVersion,
        {
          status: "VERIFIED",
          dryRunVerified: true,
        },
      );

      if (!updated) {
        throw new LpBatchRoomError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock conflict: expected version ${input.expectedVersion} does not match current run version.`,
          {
            expectedVersion: input.expectedVersion,
            currentVersion: run.version,
          },
        );
      }

      await this.appendLedgerEvent({
        teamId: input.teamId,
        runId: updated.id,
        actorId: input.actorId,
        eventType: "DRY_RUN_VERIFIED",
        units: updated.lpCount,
        idempotencyKey: input.idempotencyKey
          ? `verify:${input.idempotencyKey}`
          : generateId("evt_ver"),
        metadataJson: {
          manifestChecksumHex: updated.manifestChecksumHex,
          version: updated.version,
        },
        secret,
      });

      return updated;
    });
  }

  public async commitFanout(input: CommitFanoutServiceInput): Promise<{
    run: LpBatchRoomRunRecord;
    rooms: FanoutRoomReceipt[];
  }> {
    return this.runWithResilience(input.teamId, async () => {
      const secret = this.getSigningSecret();
      const run = await this.repository.findRunById(input.teamId, input.runId);
      if (!run) {
        throw new LpBatchRoomError(
          404,
          "RUN_NOT_FOUND",
          `LP batch room run "${input.runId}" was not found for this team.`,
        );
      }

      if (run.status === "COMMITTED") {
        throw new LpBatchRoomError(
          409,
          "ALREADY_COMMITTED",
          "This LP batch room run has already been committed.",
        );
      }

      if (!run.dryRunVerified || run.status !== "VERIFIED") {
        throw new LpBatchRoomError(
          409,
          "DRY_RUN_NOT_VERIFIED",
          "Dry-run manifest verification (VERIFY_DRY_RUN) must succeed before committing LP batch room fanout.",
          { status: run.status, dryRunVerified: run.dryRunVerified },
        );
      }

      const recomputed = computeManifestChecksum(run.lpAllocationsJson);
      if (
        !timingSafeEqualHex(
          run.manifestChecksumHex,
          input.manifestChecksumHex,
        ) ||
        !timingSafeEqualHex(recomputed, input.manifestChecksumHex)
      ) {
        throw new LpBatchRoomError(
          422,
          "CHECKSUM_MISMATCH",
          "Manifest SHA-256 checksum mismatch at commit time. Fanout blocked to prevent wrong LP K-1 attachment.",
          {
            expectedChecksumHex: run.manifestChecksumHex,
            providedChecksumHex: input.manifestChecksumHex,
          },
        );
      }

      this.validateAllocations(run.lpAllocationsJson);

      const committedAt = new Date(this.now());
      const updated = await this.repository.updateRunWithVersion(
        input.teamId,
        input.runId,
        input.expectedVersion,
        {
          status: "COMMITTED",
          dryRunVerified: true,
          committedAt,
        },
      );

      if (!updated) {
        throw new LpBatchRoomError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock conflict: expected version ${input.expectedVersion} does not match current run version.`,
          {
            expectedVersion: input.expectedVersion,
            currentVersion: run.version,
          },
        );
      }

      await this.appendLedgerEvent({
        teamId: input.teamId,
        runId: updated.id,
        actorId: input.actorId,
        eventType: "FANOUT_COMMITTED",
        units: updated.lpCount,
        idempotencyKey: input.idempotencyKey
          ? `commit:${input.idempotencyKey}`
          : generateId("evt_com"),
        metadataJson: {
          manifestChecksumHex: updated.manifestChecksumHex,
          committedAt: committedAt.toISOString(),
          lpCount: updated.lpCount,
        },
        secret,
      });

      const coverNoteByLpId = new Map(
        updated.coverNotesJson.map((note) => [note.lpId, note]),
      );

      const rooms: FanoutRoomReceipt[] = updated.lpAllocationsJson.map(
        (alloc) => ({
          lpId: alloc.lpId,
          lpName: alloc.lpName,
          lpEmail: alloc.lpEmail,
          roomSlug: alloc.roomSlug,
          attachmentFileName: alloc.attachmentFileName,
          attachmentSha256: alloc.attachmentSha256,
          watermarkText: alloc.watermarkText,
          aclPermissions: [...alloc.aclPermissions],
          coverNote: coverNoteByLpId.get(alloc.lpId) ?? null,
        }),
      );

      return { run: updated, rooms };
    });
  }

  public async updateCoverNotes(
    input: UpdateCoverNotesServiceInput,
  ): Promise<LpBatchRoomRunRecord> {
    return this.runWithResilience(input.teamId, async () => {
      const secret = this.getSigningSecret();
      const run = await this.repository.findRunById(input.teamId, input.runId);
      if (!run) {
        throw new LpBatchRoomError(
          404,
          "RUN_NOT_FOUND",
          `LP batch room run "${input.runId}" was not found for this team.`,
        );
      }
      if (run.status === "COMMITTED") {
        throw new LpBatchRoomError(
          409,
          "ALREADY_COMMITTED",
          "Cannot modify cover notes after fanout has been committed.",
        );
      }

      const generatedAt = new Date(this.now()).toISOString();
      const incomingMap = new Map(
        input.coverNotes.map((n) => [n.lpId.trim(), n]),
      );

      const nextNotes: LpCoverNote[] = run.coverNotesJson.map((existing) => {
        const override = incomingMap.get(existing.lpId);
        if (!override) return existing;
        return {
          ...existing,
          subject: override.subject.trim(),
          body: override.body.trim(),
          generatedAt,
          sourceRef: "R38",
        };
      });

      const updated = await this.repository.updateRunWithVersion(
        input.teamId,
        input.runId,
        input.expectedVersion,
        { coverNotesJson: nextNotes },
      );

      if (!updated) {
        throw new LpBatchRoomError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock conflict: expected version ${input.expectedVersion} does not match current run version.`,
          {
            expectedVersion: input.expectedVersion,
            currentVersion: run.version,
          },
        );
      }

      await this.appendLedgerEvent({
        teamId: input.teamId,
        runId: updated.id,
        actorId: input.actorId,
        eventType: "COVER_NOTES_UPDATED",
        units: input.coverNotes.length,
        idempotencyKey: input.idempotencyKey
          ? `notes:${input.idempotencyKey}`
          : generateId("evt_note"),
        metadataJson: { updatedCount: input.coverNotes.length },
        secret,
      });

      return updated;
    });
  }

  public async getRun(
    teamId: string,
    runId: string,
  ): Promise<{
    run: LpBatchRoomRunRecord;
    usageEvents: LpBatchRoomUsageEventRecord[];
    health: TenantHealthState;
  }> {
    return this.runWithResilience(teamId, async () => {
      const run = await this.repository.findRunById(teamId, runId);
      if (!run) {
        throw new LpBatchRoomError(
          404,
          "RUN_NOT_FOUND",
          `LP batch room run "${runId}" was not found for this team.`,
        );
      }
      const usageEvents = await this.repository.listUsageEvents(teamId, runId);
      return {
        run,
        usageEvents,
        health: this.getTenantHealth(teamId),
      };
    });
  }

  public async listRuns(params: {
    teamId: string;
    status?: LpBatchRoomStatus;
    quarterLabel?: string;
    limit?: number;
  }): Promise<{
    runs: LpBatchRoomRunRecord[];
    usageEvents: LpBatchRoomUsageEventRecord[];
    health: TenantHealthState;
  }> {
    return this.runWithResilience(params.teamId, async () => {
      const [runs, usageEvents] = await Promise.all([
        this.repository.listRuns({
          teamId: params.teamId,
          status: params.status,
          quarterLabel: params.quarterLabel,
          limit: params.limit,
        }),
        this.repository.listUsageEvents(params.teamId),
      ]);
      return {
        runs,
        usageEvents,
        health: this.getTenantHealth(params.teamId),
      };
    });
  }

  public async deleteRun(
    input: DeleteRunServiceInput,
  ): Promise<{ deleted: boolean; runId: string }> {
    return this.runWithResilience(input.teamId, async () => {
      const deleted = await this.repository.deleteRunCascade(
        input.teamId,
        input.runId,
      );
      if (!deleted) {
        throw new LpBatchRoomError(
          404,
          "RUN_NOT_FOUND",
          `LP batch room run "${input.runId}" was not found for this team.`,
        );
      }
      return { deleted: true, runId: input.runId };
    });
  }
}
