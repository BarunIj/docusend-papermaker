import { randomUUID } from "node:crypto";
import {
  type DynamicWatermarkPolicyRecord,
  type ListWatermarkPoliciesOptions,
  type WatermarkPolicyStatus,
  type WatermarkRenderAuditRecord,
} from "./types";

export interface CreatePolicyRepoInput {
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  templateText: string;
  opacity: number;
  rotationDeg: number;
  screenshotFenceEnabled: boolean;
  blurOnFocusLoss: boolean;
  status: WatermarkPolicyStatus;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdatePolicyRepoInput {
  teamId: string;
  policyId: string;
  expectedVersion: number;
  templateText: string;
  opacity: number;
  rotationDeg: number;
  screenshotFenceEnabled: boolean;
  blurOnFocusLoss: boolean;
  status: WatermarkPolicyStatus;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export type UpdatePolicyRepoResult =
  | { outcome: "UPDATED"; policy: DynamicWatermarkPolicyRecord }
  | { outcome: "NOT_FOUND" }
  | { outcome: "VERSION_CONFLICT"; currentVersion: number };

export interface CreateRenderAuditRepoInput {
  teamId: string;
  policyId: string;
  viewerHash: string;
  encryptedForensicPayload: string;
  forensicSignature: string;
  fenceRiskScore: number;
  degradedFallbackUsed: boolean;
}

export interface DeletePolicyCascadeRepoResult {
  deleted: boolean;
  deletedAuditCount: number;
}

export interface DynamicWatermarkRepository {
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DynamicWatermarkPolicyRecord | null>;
  createPolicy(
    data: CreatePolicyRepoInput,
  ): Promise<DynamicWatermarkPolicyRecord>;
  getPolicy(
    teamId: string,
    policyId: string,
  ): Promise<DynamicWatermarkPolicyRecord | null>;
  listPolicies(
    teamId: string,
    options?: ListWatermarkPoliciesOptions,
  ): Promise<DynamicWatermarkPolicyRecord[]>;
  updatePolicyWithVersionCheck(
    input: UpdatePolicyRepoInput,
  ): Promise<UpdatePolicyRepoResult>;
  recordRenderAudit(
    data: CreateRenderAuditRepoInput,
  ): Promise<WatermarkRenderAuditRecord>;
  listRenderAudits(
    teamId: string,
    policyId: string,
    limit?: number,
  ): Promise<WatermarkRenderAuditRecord[]>;
  deletePolicyCascade(
    teamId: string,
    policyId: string,
  ): Promise<DeletePolicyCascadeRepoResult>;
}

interface PrismaDynamicWatermarkDelegate {
  findUnique(
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null>;
  findFirst(
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null>;
  findMany(
    args: Record<string, unknown>,
  ): Promise<Array<Record<string, unknown>>>;
  create(args: Record<string, unknown>): Promise<Record<string, unknown>>;
  updateMany(args: Record<string, unknown>): Promise<{ count: number }>;
  deleteMany(args: Record<string, unknown>): Promise<{ count: number }>;
}

interface PrismaWatermarkAuditDelegate {
  create(args: Record<string, unknown>): Promise<Record<string, unknown>>;
  findMany(
    args: Record<string, unknown>,
  ): Promise<Array<Record<string, unknown>>>;
  count(args: Record<string, unknown>): Promise<number>;
}

interface PrismaClientLike {
  dynamicWatermarkPolicy: PrismaDynamicWatermarkDelegate;
  watermarkRenderAudit: PrismaWatermarkAuditDelegate;
}

function mapPolicyRow(
  row: Record<string, unknown>,
): DynamicWatermarkPolicyRecord {
  return {
    id: String(row.id),
    teamId: String(row.teamId),
    idempotencyKey: String(row.idempotencyKey),
    documentId: String(row.documentId),
    templateText: String(row.templateText),
    opacity: Number(row.opacity),
    rotationDeg: Number(row.rotationDeg),
    screenshotFenceEnabled: Boolean(row.screenshotFenceEnabled),
    blurOnFocusLoss: Boolean(row.blurOnFocusLoss),
    status: String(row.status) as WatermarkPolicyStatus,
    version: Number(row.version),
    auditChecksum: String(row.auditChecksum),
    payloadJson:
      row.payloadJson && typeof row.payloadJson === "object"
        ? (row.payloadJson as Record<string, unknown>)
        : {},
    createdByUserId: String(row.createdByUserId),
    createdAt:
      row.createdAt instanceof Date
        ? row.createdAt
        : new Date(String(row.createdAt)),
    updatedAt:
      row.updatedAt instanceof Date
        ? row.updatedAt
        : new Date(String(row.updatedAt)),
  };
}

function mapAuditRow(row: Record<string, unknown>): WatermarkRenderAuditRecord {
  return {
    id: String(row.id),
    teamId: String(row.teamId),
    policyId: String(row.policyId),
    viewerHash: String(row.viewerHash),
    encryptedForensicPayload: String(row.encryptedForensicPayload),
    forensicSignature: String(row.forensicSignature),
    fenceRiskScore: Number(row.fenceRiskScore),
    degradedFallbackUsed: Boolean(row.degradedFallbackUsed),
    createdAt:
      row.createdAt instanceof Date
        ? row.createdAt
        : new Date(String(row.createdAt)),
  };
}

export class PrismaDynamicWatermarkRepository implements DynamicWatermarkRepository {
  private prismaPromise: Promise<PrismaClientLike> | null = null;

  private async getClient(): Promise<PrismaClientLike> {
    if (!this.prismaPromise) {
      this.prismaPromise = import("@/lib/prisma").then((mod) => {
        const client = (mod.default ??
          mod.prisma) as unknown as PrismaClientLike;
        return client;
      });
    }
    return this.prismaPromise;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DynamicWatermarkPolicyRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.dynamicWatermarkPolicy.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    return row ? mapPolicyRow(row) : null;
  }

  async createPolicy(
    data: CreatePolicyRepoInput,
  ): Promise<DynamicWatermarkPolicyRecord> {
    const prisma = await this.getClient();
    const row = await prisma.dynamicWatermarkPolicy.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        documentId: data.documentId,
        templateText: data.templateText,
        opacity: data.opacity,
        rotationDeg: data.rotationDeg,
        screenshotFenceEnabled: data.screenshotFenceEnabled,
        blurOnFocusLoss: data.blurOnFocusLoss,
        status: data.status,
        version: 1,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
        createdByUserId: data.createdByUserId,
      },
    });
    return mapPolicyRow(row);
  }

  async getPolicy(
    teamId: string,
    policyId: string,
  ): Promise<DynamicWatermarkPolicyRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.dynamicWatermarkPolicy.findFirst({
      where: {
        id: policyId,
        teamId,
      },
    });
    return row ? mapPolicyRow(row) : null;
  }

  async listPolicies(
    teamId: string,
    options?: ListWatermarkPoliciesOptions,
  ): Promise<DynamicWatermarkPolicyRecord[]> {
    const prisma = await this.getClient();
    const where: Record<string, unknown> = { teamId };
    if (options?.documentId) {
      where.documentId = options.documentId;
    }
    if (options?.status) {
      where.status = options.status;
    }
    const rows = await prisma.dynamicWatermarkPolicy.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: options?.limit ?? 100,
    });
    return rows.map((row) => mapPolicyRow(row));
  }

  async updatePolicyWithVersionCheck(
    input: UpdatePolicyRepoInput,
  ): Promise<UpdatePolicyRepoResult> {
    const prisma = await this.getClient();
    const updated = await prisma.dynamicWatermarkPolicy.updateMany({
      where: {
        id: input.policyId,
        teamId: input.teamId,
        version: input.expectedVersion,
      },
      data: {
        templateText: input.templateText,
        opacity: input.opacity,
        rotationDeg: input.rotationDeg,
        screenshotFenceEnabled: input.screenshotFenceEnabled,
        blurOnFocusLoss: input.blurOnFocusLoss,
        status: input.status,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson,
        version: { increment: 1 },
      },
    });

    if (updated.count === 0) {
      const existing = await this.getPolicy(input.teamId, input.policyId);
      if (!existing) {
        return { outcome: "NOT_FOUND" };
      }
      return { outcome: "VERSION_CONFLICT", currentVersion: existing.version };
    }

    const refreshed = await this.getPolicy(input.teamId, input.policyId);
    if (!refreshed) {
      return { outcome: "NOT_FOUND" };
    }
    return { outcome: "UPDATED", policy: refreshed };
  }

  async recordRenderAudit(
    data: CreateRenderAuditRepoInput,
  ): Promise<WatermarkRenderAuditRecord> {
    const prisma = await this.getClient();
    const row = await prisma.watermarkRenderAudit.create({
      data: {
        teamId: data.teamId,
        policyId: data.policyId,
        viewerHash: data.viewerHash,
        encryptedForensicPayload: data.encryptedForensicPayload,
        forensicSignature: data.forensicSignature,
        fenceRiskScore: data.fenceRiskScore,
        degradedFallbackUsed: data.degradedFallbackUsed,
      },
    });
    return mapAuditRow(row);
  }

  async listRenderAudits(
    teamId: string,
    policyId: string,
    limit = 100,
  ): Promise<WatermarkRenderAuditRecord[]> {
    const prisma = await this.getClient();
    const rows = await prisma.watermarkRenderAudit.findMany({
      where: {
        teamId,
        policyId,
      },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
    return rows.map((row) => mapAuditRow(row));
  }

  async deletePolicyCascade(
    teamId: string,
    policyId: string,
  ): Promise<DeletePolicyCascadeRepoResult> {
    const prisma = await this.getClient();
    const existing = await this.getPolicy(teamId, policyId);
    if (!existing) {
      return { deleted: false, deletedAuditCount: 0 };
    }
    const auditCount = await prisma.watermarkRenderAudit.count({
      where: { teamId, policyId },
    });
    const result = await prisma.dynamicWatermarkPolicy.deleteMany({
      where: {
        id: policyId,
        teamId,
      },
    });
    return {
      deleted: result.count > 0,
      deletedAuditCount: result.count > 0 ? auditCount : 0,
    };
  }
}

export class InMemoryDynamicWatermarkRepository implements DynamicWatermarkRepository {
  private readonly policies: Map<string, DynamicWatermarkPolicyRecord> =
    new Map();
  private readonly idempotencyIndex: Map<string, string> = new Map();
  private readonly audits: Map<string, WatermarkRenderAuditRecord[]> =
    new Map();

  private static idempotencyCompositeKey(
    teamId: string,
    idempotencyKey: string,
  ): string {
    return `${teamId}::${idempotencyKey}`;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DynamicWatermarkPolicyRecord | null> {
    const id = this.idempotencyIndex.get(
      InMemoryDynamicWatermarkRepository.idempotencyCompositeKey(
        teamId,
        idempotencyKey,
      ),
    );
    if (!id) {
      return null;
    }
    const policy = this.policies.get(id);
    if (!policy || policy.teamId !== teamId) {
      return null;
    }
    return { ...policy, payloadJson: { ...policy.payloadJson } };
  }

  async createPolicy(
    data: CreatePolicyRepoInput,
  ): Promise<DynamicWatermarkPolicyRecord> {
    const now = new Date();
    const record: DynamicWatermarkPolicyRecord = {
      id: `dwm_${randomUUID()}`,
      teamId: data.teamId,
      idempotencyKey: data.idempotencyKey,
      documentId: data.documentId,
      templateText: data.templateText,
      opacity: data.opacity,
      rotationDeg: data.rotationDeg,
      screenshotFenceEnabled: data.screenshotFenceEnabled,
      blurOnFocusLoss: data.blurOnFocusLoss,
      status: data.status,
      version: 1,
      auditChecksum: data.auditChecksum,
      payloadJson: { ...data.payloadJson },
      createdByUserId: data.createdByUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.policies.set(record.id, record);
    this.idempotencyIndex.set(
      InMemoryDynamicWatermarkRepository.idempotencyCompositeKey(
        data.teamId,
        data.idempotencyKey,
      ),
      record.id,
    );
    return { ...record, payloadJson: { ...record.payloadJson } };
  }

  async getPolicy(
    teamId: string,
    policyId: string,
  ): Promise<DynamicWatermarkPolicyRecord | null> {
    const policy = this.policies.get(policyId);
    if (!policy || policy.teamId !== teamId) {
      return null;
    }
    return { ...policy, payloadJson: { ...policy.payloadJson } };
  }

  async listPolicies(
    teamId: string,
    options?: ListWatermarkPoliciesOptions,
  ): Promise<DynamicWatermarkPolicyRecord[]> {
    const limit = options?.limit ?? 100;
    const matches: DynamicWatermarkPolicyRecord[] = [];
    for (const policy of this.policies.values()) {
      if (policy.teamId !== teamId) {
        continue;
      }
      if (options?.documentId && policy.documentId !== options.documentId) {
        continue;
      }
      if (options?.status && policy.status !== options.status) {
        continue;
      }
      matches.push({ ...policy, payloadJson: { ...policy.payloadJson } });
    }
    matches.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return matches.slice(0, limit);
  }

  async updatePolicyWithVersionCheck(
    input: UpdatePolicyRepoInput,
  ): Promise<UpdatePolicyRepoResult> {
    const existing = this.policies.get(input.policyId);
    if (!existing || existing.teamId !== input.teamId) {
      return { outcome: "NOT_FOUND" };
    }
    if (existing.version !== input.expectedVersion) {
      return { outcome: "VERSION_CONFLICT", currentVersion: existing.version };
    }
    const updated: DynamicWatermarkPolicyRecord = {
      ...existing,
      templateText: input.templateText,
      opacity: input.opacity,
      rotationDeg: input.rotationDeg,
      screenshotFenceEnabled: input.screenshotFenceEnabled,
      blurOnFocusLoss: input.blurOnFocusLoss,
      status: input.status,
      auditChecksum: input.auditChecksum,
      payloadJson: { ...input.payloadJson },
      version: existing.version + 1,
      updatedAt: new Date(),
    };
    this.policies.set(updated.id, updated);
    return {
      outcome: "UPDATED",
      policy: { ...updated, payloadJson: { ...updated.payloadJson } },
    };
  }

  async recordRenderAudit(
    data: CreateRenderAuditRepoInput,
  ): Promise<WatermarkRenderAuditRecord> {
    const policy = this.policies.get(data.policyId);
    if (!policy || policy.teamId !== data.teamId) {
      throw new Error(
        "Cannot record render audit for non-existent or cross-tenant policy",
      );
    }
    const record: WatermarkRenderAuditRecord = {
      id: `wra_${randomUUID()}`,
      teamId: data.teamId,
      policyId: data.policyId,
      viewerHash: data.viewerHash,
      encryptedForensicPayload: data.encryptedForensicPayload,
      forensicSignature: data.forensicSignature,
      fenceRiskScore: data.fenceRiskScore,
      degradedFallbackUsed: data.degradedFallbackUsed,
      createdAt: new Date(),
    };
    const existing = this.audits.get(data.policyId) ?? [];
    existing.unshift(record);
    this.audits.set(data.policyId, existing);
    return { ...record };
  }

  async listRenderAudits(
    teamId: string,
    policyId: string,
    limit = 100,
  ): Promise<WatermarkRenderAuditRecord[]> {
    const list = this.audits.get(policyId) ?? [];
    return list
      .filter((item) => item.teamId === teamId)
      .slice(0, limit)
      .map((item) => ({ ...item }));
  }

  async deletePolicyCascade(
    teamId: string,
    policyId: string,
  ): Promise<DeletePolicyCascadeRepoResult> {
    const existing = this.policies.get(policyId);
    if (!existing || existing.teamId !== teamId) {
      return { deleted: false, deletedAuditCount: 0 };
    }
    const auditsForPolicy = this.audits.get(policyId) ?? [];
    const deletedAuditCount = auditsForPolicy.length;
    this.audits.delete(policyId);
    this.idempotencyIndex.delete(
      InMemoryDynamicWatermarkRepository.idempotencyCompositeKey(
        existing.teamId,
        existing.idempotencyKey,
      ),
    );
    this.policies.delete(policyId);
    return { deleted: true, deletedAuditCount };
  }
}
