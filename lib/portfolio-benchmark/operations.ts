import { randomUUID } from "node:crypto";
import { z } from "zod";

import { report } from "@/lib/investor-analytics/operations";
import { primaryPdfVersion } from "@/lib/investor-analytics/pdf";
import { visibleRooms } from "@/lib/multi-tier-vdr/access";
import {
  type Input,
  type Mutation,
  OperationError,
  type Workspace,
} from "@/lib/workspace-operations/endpoint";
import { sealed, verified } from "@/lib/workspace-operations/proof";

import { FUNDING_STAGES, K_ANONYMITY_MIN as minimum } from "./types";

const domain = "portfolio-benchmark";
const sectors = [
  "Technology",
  "Finance",
  "Healthcare",
  "Industrial",
  "Consumer",
  "Other",
] as const;
const choice = z
  .object({
    attachmentId: z.string().min(1).max(128),
    fundingStage: z.enum(FUNDING_STAGES),
    sector: z.enum(sectors),
    closed: z.boolean(),
  })
  .strict();
const ref = z
  .object({ id: z.string().uuid(), version: z.number().int().positive() })
  .strict();
async function sources({ tx, teamId, role }: Workspace) {
  const list = await tx.dataroomDocument.findMany({
    where: {
      dataroom: { teamId, isFrozen: false, ...visibleRooms(role, true) },
      document: { teamId, versions: { some: primaryPdfVersion } },
    },
    orderBy: { id: "asc" },
    take: 200,
    select: {
      id: true,
      dataroom: { select: { id: true, name: true } },
      document: {
        select: {
          id: true,
          name: true,
          versions: {
            where: { isPrimary: true },
            take: 2,
            select: { id: true, numPages: true },
          },
        },
      },
    },
  });
  return list.flatMap((r) => {
    const v = r.document.versions[0];
    if (r.document.versions.length !== 1 || !v.numPages || v.numPages < 1)
      return [];
    return [
      {
        id: r.id,
        roomId: r.dataroom.id,
        documentId: r.document.id,
        versionId: v.id,
        name: r.dataroom.name + " / " + r.document.name,
        slides: v.numPages,
      },
    ];
  });
}
type Source = Awaited<ReturnType<typeof sources>>[number];
async function sample(ctx: Workspace, file: Source) {
  const pages = await report(ctx, file);
  if (!pages.length) return null;
  const dwell = pages.reduce((total, p) => total + p.dwellMs / p.readers, 0);
  return {
    seconds: Math.min(1800, Math.round(dwell / 1000)),
    slides: Math.min(200, file.slides),
  };
}
function metrics(
  values: { seconds: number; slides: number; closed: boolean }[],
) {
  if (values.length < minimum) return null;
  const quantile = (nums: number[], q: number) => {
    nums.sort((a, b) => a - b);
    const pos = (nums.length - 1) * q;
    return Math.round(
      nums[Math.floor(pos)] +
        (pos - Math.floor(pos)) *
          (nums[Math.ceil(pos)] - nums[Math.floor(pos)]),
    );
  };
  const seconds = values.map((v) => v.seconds);
  return {
    sampleSizeK: values.length,
    medianSlideCount: quantile(
      values.map((v) => v.slides),
      0.5,
    ),
    medianDwellSeconds: quantile(seconds, 0.5),
    p75DwellSeconds: quantile([...seconds], 0.75),
    closeRatePct: Math.round(
      (values.filter((v) => v.closed).length * 100) / values.length,
    ),
  };
}
async function aggregate(
  ctx: Workspace,
  files: Source[],
  sector: string,
  fundingStage: string,
) {
  const rows = await ctx.tx.portfolioContribution.findMany({
    where: { teamId: ctx.teamId, sector, fundingStage },
    take: 201,
  });
  if (rows.length > 200) throw new OperationError(422, "COHORT_LIMIT");
  if (rows.length < minimum) return null;
  const values = [];
  for (const row of rows) {
    const r = verified(domain, row);
    const file = files.find(
      (f) =>
        f.id === r.attachmentId &&
        f.roomId === r.roomId &&
        f.documentId === r.documentId &&
        f.versionId === r.revisionId,
    );
    if (!file) continue;
    const s = await sample(ctx, file);
    if (s) values.push({ ...s, closed: r.closed });
  }
  const all = metrics(values);
  if (!all) return null;
  const closed = metrics(values.filter((v) => v.closed));
  return { all, closed };
}
async function refresh(
  ctx: Mutation,
  files: Source[],
  sector: string,
  fundingStage: string,
) {
  const { tx, teamId, userId } = ctx;
  const idempotencyKey = "portfolio.v1." + fundingStage + "." + sector;
  const old = await tx.portfolioBenchmarkCohort.findUnique({
    where: { teamId_idempotencyKey: { teamId, idempotencyKey } },
  });
  const live = await aggregate(ctx, files, sector, fundingStage);
  const values = live?.all ?? {
    sampleSizeK: 0,
    medianSlideCount: 0,
    medianDwellSeconds: 0,
    p75DwellSeconds: 0,
    closeRatePct: 0,
  };
  const status = live ? "PUBLISHED" : "SUPPRESSED";
  const state = {
    id: old?.id ?? randomUUID(),
    teamId,
    fundingStage,
    sector,
    status,
    version: (old?.version ?? 0) + 1,
    cohortName: fundingStage + " / " + sector,
    idempotencyKey,
    kAnonymityMin: minimum,
    ...values,
    benchmarkMetricsJson: { windowDays: 30, closed: live?.closed ?? null },
    deletedAt: null,
  };
  const data = {
    ...state,
    cohortDigestHex: sealed("room-aggregate", state).auditChecksum,
  };
  await tx.portfolioBenchmarkCohort.upsert({
    where: { teamId_idempotencyKey: { teamId, idempotencyKey } },
    create: data,
    update: data,
  });
  const event = {
    teamId,
    cohortId: state.id,
    actorId: userId,
    eventType: ctx.method === "DELETE" ? "WITHDRAW" : "REFRESH",
    units: 1,
    idempotencyKey: ctx.key,
    metadataJson: { version: state.version, status },
  };
  await tx.portfolioBenchmarkUsageEvent.create({
    data: {
      ...event,
      eventHash: sealed("aggregate-usage", event).auditChecksum,
    },
  });
}
export async function read(ctx: Workspace, raw: Input) {
  z.object({}).strict().parse(raw);
  const { tx, teamId } = ctx,
    files = await sources(ctx);
  const enrolled = await tx.portfolioContribution.findMany({
    where: { teamId },
    orderBy: { id: "asc" },
  });
  const contributions = enrolled.map((row) => {
    const r = verified(domain, row);
    const f = files.find(
      (v) =>
        v.id === r.attachmentId &&
        v.roomId === r.roomId &&
        v.documentId === r.documentId,
    );
    return {
      id: r.id,
      version: r.version,
      name: f?.name ?? "Unavailable source",
      roomId: r.roomId,
      sector: r.sector,
      fundingStage: r.fundingStage,
      closed: r.closed,
      stale: f?.versionId !== r.revisionId,
    };
  });
  const rows = await tx.portfolioBenchmarkCohort.findMany({
    where: {
      teamId,
      idempotencyKey: { startsWith: "portfolio.v1." },
      status: "PUBLISHED",
      deletedAt: null,
    },
    orderBy: { id: "asc" },
  });
  const benchmarks = [];
  for (const { cohortDigestHex, ...row } of rows) {
    verified("room-aggregate", { ...row, auditChecksum: cohortDigestHex });
    const { sector, fundingStage } = row;
    const live = await aggregate(ctx, files, sector, fundingStage);
    if (live)
      benchmarks.push({
        sector,
        fundingStage,
        ...live.all,
        closedBaseline: live.closed,
      });
  }
  return {
    contributions,
    documents: files.map(({ id, name, roomId }) => ({ id, name, roomId })),
    stages: FUNDING_STAGES,
    sectors,
    minimum,
    benchmarks,
  };
}
export async function write(ctx: Mutation, raw: Input) {
  const { teamId, tx, method } = ctx,
    files = await sources(ctx);
  const v = method === "POST" ? null : ref.parse(raw);
  const old = v
    ? await tx.portfolioContribution.findFirst({ where: { id: v.id, teamId } })
    : null;
  if (v && (!old || verified(domain, old).version !== v.version))
    throw new OperationError(409, "CONTRIBUTION_CHANGED");
  if (method === "DELETE" && old) {
    await tx.portfolioContribution.delete({
      where: { teamId, id: old.id, version: old.version },
    });
    await refresh(ctx, files, old.sector, old.fundingStage);
    return { target: old.id, revision: old.version + 1 };
  }
  const cmd = old ?? choice.parse(raw);
  const file = files.find((f) => f.id === cmd.attachmentId);
  if (
    !file ||
    (old && (file.roomId !== old.roomId || file.documentId !== old.documentId))
  )
    throw new OperationError(404, "ATTACHMENT_MISSING");
  if (
    !old &&
    (await tx.portfolioContribution.findFirst({
      where: {
        teamId,
        OR: [{ roomId: file.roomId }, { documentId: file.documentId }],
      },
    }))
  )
    throw new OperationError(409, "ALREADY_CONTRIBUTING");
  if (!(await sample(ctx, file)))
    throw new OperationError(409, "INSUFFICIENT_READERS");
  const data = sealed(domain, {
    id: old?.id ?? randomUUID(),
    teamId,
    roomId: file.roomId,
    documentId: file.documentId,
    revisionId: file.versionId,
    attachmentId: file.id,
    fundingStage: cmd.fundingStage,
    sector: cmd.sector,
    closed: cmd.closed,
    version: (old?.version ?? 0) + 1,
  });
  if (old)
    await tx.portfolioContribution.update({
      where: { teamId, id: old.id, version: old.version },
      data,
    });
  else await tx.portfolioContribution.create({ data });
  await refresh(ctx, files, cmd.sector, cmd.fundingStage);
  return { target: data.id, revision: data.version };
}
