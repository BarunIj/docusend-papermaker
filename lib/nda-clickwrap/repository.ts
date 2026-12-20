import { randomUUID } from "node:crypto";
import {
  type NdaAcceptanceReceiptRecord,
  type NdaClickwrapPolicyRecord,
  type NdaPolicyStatus,
  type NdaRuleDag,
} from "./types.ts";

export interface CreatePolicyPersistenceInput {
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  ndaTitle: string;
  ndaBodySha256: string;
  ruleDagJson: NdaRuleDag;
  requireFullScroll: boolean;
  status: NdaPolicyStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdatePolicyPersistencePatch {
  ndaTitle?: string;
  ndaBodySha256?: string;
  ruleDagJson?: NdaRuleDag;
  requireFullScroll?: boolean;
  status?: NdaPolicyStatus;
  auditChecksum?: string;
  payloadJson?: Record<string, unknown>;
}

export interface AppendReceiptPersistenceInput {
  teamId: string;
  policyId: string;
  signerEmailHash: string;
  ndaBodySha256: string;
  previousChainHash: string;
  entryChainHash: string;
  hmacSignature: string;
}

export interface NdaClickwrapRepository {
  findPolicyById(
    teamId: string,
    id: string,
  ): Promise<NdaClickwrapPolicyRecord | null>;
  findPolicyByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<NdaClickwrapPolicyRecord | null>;
  listPoliciesByTeam(
    teamId: string,
    documentId?: string,
  ): Promise<NdaClickwrapPolicyRecord[]>;
  createPolicy(
    input: CreatePolicyPersistenceInput,
  ): Promise<NdaClickwrapPolicyRecord>;
  updatePolicyOptimistic(
    teamId: string,
    id: string,
    expectedVersion: number,
    patch: UpdatePolicyPersistencePatch,
  ): Promise<NdaClickwrapPolicyRecord | null>;
  appendReceipt(
    input: AppendReceiptPersistenceInput,
  ): Promise<NdaAcceptanceReceiptRecord>;
  listReceiptsForPolicy(
    teamId: string,
    policyId: string,
  ): Promise<NdaAcceptanceReceiptRecord[]>;
  countReceiptsForPolicy(teamId: string, policyId: string): Promise<number>;
}

interface PrismaDelegateLike {
  ndaClickwrapPolicy: {
    findFirst(args: Record<string, unknown>): Promise<unknown>;
    findUnique(args: Record<string, unknown>): Promise<unknown>;
    findMany(args: Record<string, unknown>): Promise<unknown[]>;
    create(args: Record<string, unknown>): Promise<unknown>;
    updateMany(args: Record<string, unknown>): Promise<{ count: number }>;
  };
  ndaAcceptanceReceipt: {
    create(args: Record<string, unknown>): Promise<unknown>;
    findMany(args: Record<string, unknown>): Promise<unknown[]>;
    count(args: Record<string, unknown>): Promise<number>;
  };
}

function mapPolicyRow(row: unknown): NdaClickwrapPolicyRecord {
  const r = row as Record<string, unknown>;
  return {
    id: String(r.id),
    teamId: String(r.teamId),
    idempotencyKey: String(r.idempotencyKey),
    documentId: String(r.documentId),
    ndaTitle: String(r.ndaTitle),
    ndaBodySha256: String(r.ndaBodySha256),
    ruleDagJson: r.ruleDagJson as NdaRuleDag,
    requireFullScroll: Boolean(r.requireFullScroll),
    status: String(r.status) as NdaPolicyStatus,
    version: Number(r.version),
    auditChecksum: String(r.auditChecksum),
    payloadJson: (r.payloadJson ?? {}) as Record<string, unknown>,
    createdByUserId: String(r.createdByUserId),
    createdAt:
      r.createdAt instanceof Date ? r.createdAt : new Date(String(r.createdAt)),
    updatedAt:
      r.updatedAt instanceof Date ? r.updatedAt : new Date(String(r.updatedAt)),
  };
}

function mapReceiptRow(row: unknown): NdaAcceptanceReceiptRecord {
  const r = row as Record<string, unknown>;
  return {
    id: String(r.id),
    teamId: String(r.teamId),
    policyId: String(r.policyId),
    signerEmailHash: String(r.signerEmailHash),
    ndaBodySha256: String(r.ndaBodySha256),
    previousChainHash: String(r.previousChainHash),
    entryChainHash: String(r.entryChainHash),
    hmacSignature: String(r.hmacSignature),
    acceptedAt:
      r.acceptedAt instanceof Date
        ? r.acceptedAt
        : new Date(String(r.acceptedAt)),
  };
}

export class PrismaNdaClickwrapRepository implements NdaClickwrapRepository {
  private prismaClient: PrismaDelegateLike | null;

  constructor(prismaClient?: PrismaDelegateLike) {
    this.prismaClient = prismaClient ?? null;
  }

  private async getClient(): Promise<PrismaDelegateLike> {
    if (this.prismaClient) {
      return this.prismaClient;
    }
    const mod = (await import("@/lib/prisma")) as {
      default?: PrismaDelegateLike;
      prisma?: PrismaDelegateLike;
    };
    const resolved = mod.prisma ?? mod.default;
    if (!resolved) {
      throw new Error("Prisma client could not be resolved from @/lib/prisma");
    }
    this.prismaClient = resolved;
    return resolved;
  }

  async findPolicyById(
    teamId: string,
    id: string,
  ): Promise<NdaClickwrapPolicyRecord | null> {
    const client = await this.getClient();
    const row = await client.ndaClickwrapPolicy.findFirst({
      where: { id, teamId },
    });
    return row ? mapPolicyRow(row) : null;
  }

  async findPolicyByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<NdaClickwrapPolicyRecord | null> {
    const client = await this.getClient();
    const row = await client.ndaClickwrapPolicy.findUnique({
      where: { teamId_idempotencyKey: { teamId, idempotencyKey } },
    });
    return row ? mapPolicyRow(row) : null;
  }

  async listPoliciesByTeam(
    teamId: string,
    documentId?: string,
  ): Promise<NdaClickwrapPolicyRecord[]> {
    const client = await this.getClient();
    const where: Record<string, unknown> = { teamId };
    if (documentId) {
      where.documentId = documentId;
    }
    const rows = await client.ndaClickwrapPolicy.findMany({
      where,
      orderBy: { createdAt: "desc" },
    });
    return rows.map(mapPolicyRow);
  }

  async createPolicy(
    input: CreatePolicyPersistenceInput,
  ): Promise<NdaClickwrapPolicyRecord> {
    const client = await this.getClient();
    const row = await client.ndaClickwrapPolicy.create({
      data: {
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        documentId: input.documentId,
        ndaTitle: input.ndaTitle,
        ndaBodySha256: input.ndaBodySha256,
        ruleDagJson: input.ruleDagJson,
        requireFullScroll: input.requireFullScroll,
        status: input.status,
        version: input.version,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson,
        createdByUserId: input.createdByUserId,
      },
    });
    return mapPolicyRow(row);
  }

  async updatePolicyOptimistic(
    teamId: string,
    id: string,
    expectedVersion: number,
    patch: UpdatePolicyPersistencePatch,
  ): Promise<NdaClickwrapPolicyRecord | null> {
    const client = await this.getClient();
    const result = await client.ndaClickwrapPolicy.updateMany({
      where: { id, teamId, version: expectedVersion },
      data: {
        ...patch,
        version: expectedVersion + 1,
      },
    });
    if (result.count === 0) {
      return null;
    }
    return this.findPolicyById(teamId, id);
  }

  async appendReceipt(
    input: AppendReceiptPersistenceInput,
  ): Promise<NdaAcceptanceReceiptRecord> {
    const client = await this.getClient();
    const row = await client.ndaAcceptanceReceipt.create({
      data: {
        teamId: input.teamId,
        policyId: input.policyId,
        signerEmailHash: input.signerEmailHash,
        ndaBodySha256: input.ndaBodySha256,
        previousChainHash: input.previousChainHash,
        entryChainHash: input.entryChainHash,
        hmacSignature: input.hmacSignature,
      },
    });
    return mapReceiptRow(row);
  }

  async listReceiptsForPolicy(
    teamId: string,
    policyId: string,
  ): Promise<NdaAcceptanceReceiptRecord[]> {
    const client = await this.getClient();
    const rows = await client.ndaAcceptanceReceipt.findMany({
      where: { teamId, policyId },
      orderBy: [{ acceptedAt: "asc" }, { id: "asc" }],
    });
    return rows.map(mapReceiptRow);
  }

  async countReceiptsForPolicy(
    teamId: string,
    policyId: string,
  ): Promise<number> {
    const client = await this.getClient();
    return client.ndaAcceptanceReceipt.count({
      where: { teamId, policyId },
    });
  }
}

export class InMemoryNdaClickwrapRepository implements NdaClickwrapRepository {
  private readonly policies: Map<string, NdaClickwrapPolicyRecord>;
  private readonly receipts: NdaAcceptanceReceiptRecord[];

  constructor() {
    this.policies = new Map<string, NdaClickwrapPolicyRecord>();
    this.receipts = [];
  }

  async findPolicyById(
    teamId: string,
    id: string,
  ): Promise<NdaClickwrapPolicyRecord | null> {
    const found = this.policies.get(id);
    if (!found || found.teamId !== teamId) {
      return null;
    }
    return structuredClone(found);
  }

  async findPolicyByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<NdaClickwrapPolicyRecord | null> {
    for (const policy of this.policies.values()) {
      if (
        policy.teamId === teamId &&
        policy.idempotencyKey === idempotencyKey
      ) {
        return structuredClone(policy);
      }
    }
    return null;
  }

  async listPoliciesByTeam(
    teamId: string,
    documentId?: string,
  ): Promise<NdaClickwrapPolicyRecord[]> {
    const results: NdaClickwrapPolicyRecord[] = [];
    for (const policy of this.policies.values()) {
      if (policy.teamId !== teamId) {
        continue;
      }
      if (documentId && policy.documentId !== documentId) {
        continue;
      }
      results.push(structuredClone(policy));
    }
    return results.sort(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
    );
  }

  async createPolicy(
    input: CreatePolicyPersistenceInput,
  ): Promise<NdaClickwrapPolicyRecord> {
    const now = new Date();
    const record: NdaClickwrapPolicyRecord = {
      id: `nda_pol_${randomUUID()}`,
      teamId: input.teamId,
      idempotencyKey: input.idempotencyKey,
      documentId: input.documentId,
      ndaTitle: input.ndaTitle,
      ndaBodySha256: input.ndaBodySha256,
      ruleDagJson: structuredClone(input.ruleDagJson),
      requireFullScroll: input.requireFullScroll,
      status: input.status,
      version: input.version,
      auditChecksum: input.auditChecksum,
      payloadJson: structuredClone(input.payloadJson),
      createdByUserId: input.createdByUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.policies.set(record.id, record);
    return structuredClone(record);
  }

  async updatePolicyOptimistic(
    teamId: string,
    id: string,
    expectedVersion: number,
    patch: UpdatePolicyPersistencePatch,
  ): Promise<NdaClickwrapPolicyRecord | null> {
    const existing = this.policies.get(id);
    if (
      !existing ||
      existing.teamId !== teamId ||
      existing.version !== expectedVersion
    ) {
      return null;
    }
    const updated: NdaClickwrapPolicyRecord = {
      ...existing,
      ndaTitle: patch.ndaTitle ?? existing.ndaTitle,
      ndaBodySha256: patch.ndaBodySha256 ?? existing.ndaBodySha256,
      ruleDagJson: patch.ruleDagJson
        ? structuredClone(patch.ruleDagJson)
        : existing.ruleDagJson,
      requireFullScroll:
        patch.requireFullScroll !== undefined
          ? patch.requireFullScroll
          : existing.requireFullScroll,
      status: patch.status ?? existing.status,
      auditChecksum: patch.auditChecksum ?? existing.auditChecksum,
      payloadJson: patch.payloadJson
        ? structuredClone(patch.payloadJson)
        : existing.payloadJson,
      version: existing.version + 1,
      updatedAt: new Date(),
    };
    this.policies.set(id, updated);
    return structuredClone(updated);
  }

  async appendReceipt(
    input: AppendReceiptPersistenceInput,
  ): Promise<NdaAcceptanceReceiptRecord> {
    const record: NdaAcceptanceReceiptRecord = {
      id: `nda_rcpt_${randomUUID()}`,
      teamId: input.teamId,
      policyId: input.policyId,
      signerEmailHash: input.signerEmailHash,
      ndaBodySha256: input.ndaBodySha256,
      previousChainHash: input.previousChainHash,
      entryChainHash: input.entryChainHash,
      hmacSignature: input.hmacSignature,
      acceptedAt: new Date(),
    };
    this.receipts.push(record);
    return structuredClone(record);
  }

  async listReceiptsForPolicy(
    teamId: string,
    policyId: string,
  ): Promise<NdaAcceptanceReceiptRecord[]> {
    return this.receipts
      .filter((r) => r.teamId === teamId && r.policyId === policyId)
      .map((r) => structuredClone(r));
  }

  async countReceiptsForPolicy(
    teamId: string,
    policyId: string,
  ): Promise<number> {
    return this.receipts.filter(
      (r) => r.teamId === teamId && r.policyId === policyId,
    ).length;
  }

  tamperReceiptForTest(
    receiptId: string,
    mutator: (receipt: NdaAcceptanceReceiptRecord) => void,
  ): void {
    const target = this.receipts.find((r) => r.id === receiptId);
    if (!target) {
      throw new Error(`Receipt not found for test tamper: ${receiptId}`);
    }
    mutator(target);
  }
}
