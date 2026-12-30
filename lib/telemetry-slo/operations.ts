import { randomUUID } from "node:crypto";
import { z } from "zod";

import {
  type Input,
  type Mutation,
  OperationError,
  type Workspace,
} from "@/lib/workspace-operations/endpoint";
import { sealed, verified } from "@/lib/workspace-operations/proof";

import { TELEMETRY_SLO_EVENT_TYPE } from "./service";

const feature = "telemetry-slo";
const create = z
  .object({
    serviceName: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
    windowMinutes: z.number().int().min(1).max(60),
    sloTargetPct: z.number().min(90).max(99.999),
  })
  .strict();
const ref = z
  .object({ id: z.string().uuid(), version: z.number().int().positive() })
  .strict();
const valid = [{ status: { lt: 400 } }, { status: { gte: 500 } }];

export async function read({ tx, teamId }: Workspace, raw: Input) {
  const { id } = ref.pick({ id: true }).partial().parse(raw);
  const now = new Date();
  const services = await tx.workspaceSpan.findMany({
    where: {
      teamId,
      feature: { not: feature },
      observedAt: { gte: new Date(+now - 3600000), lt: now },
      OR: valid,
    },
    distinct: ["feature"],
    select: { feature: true },
    take: 40,
    orderBy: { feature: "asc" },
  });
  const rows = await tx.telemetrySloWindow.findMany({
    where: { teamId, id, status: { not: "ARCHIVED" } },
    orderBy: { createdAt: "desc" },
    take: 20,
  });
  if (id && !rows.length) throw new OperationError(404, "WINDOW_MISSING");
  return {
    schemaVersion: 1,
    eventType: TELEMETRY_SLO_EVENT_TYPE,
    services: services.map((r) => r.feature),
    windows: rows.map((row) => {
      const {
        id,
        version,
        serviceName,
        windowMinutes,
        totalTraces,
        sampledTraces,
        errorTraces,
        highLatencyCnt,
        p95LatencyMs,
        sloTargetPct,
        errorBudgetPct,
        status,
        payloadJson,
      } = verified(feature, row);
      return {
        id,
        version,
        serviceName,
        windowMinutes,
        totalTraces,
        sampledTraces,
        errorTraces,
        highLatencyCnt,
        p95LatencyMs,
        sloTargetPct,
        errorBudgetPct,
        status,
        report: payloadJson,
      };
    }),
  };
}

export async function write(
  { tx, teamId, key, userId, method }: Mutation,
  raw: Input,
) {
  if (method !== "POST") {
    const { id, version } = ref.parse(raw);
    const old = await tx.telemetrySloWindow.findFirst({
      where: { id, teamId, status: { not: "ARCHIVED" } },
    });
    if (!old) throw new OperationError(404, "WINDOW_MISSING");
    verified(feature, old);
    if (old.version !== version) throw new OperationError(409, "STALE_WINDOW");
    const status = method === "DELETE" ? "ARCHIVED" : "REVIEWED";
    const updated = sealed(feature, { ...old, status, version: version + 1 });
    await tx.telemetrySloWindow.update({
      where: { teamId, id, version },
      data: {
        status,
        version: version + 1,
        auditChecksum: updated.auditChecksum,
      },
    });
    return { target: id, revision: version + 1 };
  }
  const data = create.parse(raw);
  const end = new Date(),
    start = new Date(+end - data.windowMinutes * 60000);
  const spans = await tx.workspaceSpan.findMany({
    where: {
      teamId,
      feature: data.serviceName,
      observedAt: { gte: start, lt: end },
      OR: valid,
    },
    orderBy: [{ latencyMs: "asc" }, { id: "asc" }],
    take: 7201,
  });
  if (data.serviceName === feature || !spans.length)
    throw new OperationError(409, "NO_TRAFFIC");
  if (spans.length > 7200) throw new OperationError(409, "REDUCE_WINDOW");
  const totalTraces = spans.length,
    errorTraces = spans.filter((s) => s.status >= 500).length;
  const sampled = spans.filter((s) => s.sampled);
  const errorBudgetPct = Number(
    Math.max(
      0,
      100 * (1 - errorTraces / totalTraces / (1 - data.sloTargetPct / 100)),
    ).toFixed(4),
  );
  const id = randomUUID();
  const payloadJson = {
    start: start.toISOString(),
    end: end.toISOString(),
    units: spans.reduce((sum, s) => sum + s.units, 0),
    buckets: [50, 250, 500, 3600000].map((ms) => ({
      ms,
      count: spans.filter((s) => s.latencyMs <= ms).length,
    })),
    samples: sampled.map((s) => ({
      traceId: s.id,
      method: s.verb,
      time: s.observedAt.toISOString(),
      status: s.status,
      ms: s.latencyMs,
      units: s.units,
    })),
  };
  await tx.telemetrySloWindow.create({
    data: sealed(feature, {
      ...data,
      id,
      teamId,
      idempotencyKey: key,
      createdByUserId: userId,
      version: 1,
      status:
        errorBudgetPct === 0
          ? "SLO_BREACHED"
          : errorBudgetPct < 25
            ? "BUDGET_WARNING"
            : "HEALTHY",
      totalTraces,
      errorTraces,
      highLatencyCnt: spans.filter((s) => s.latencyMs >= 500).length,
      p95LatencyMs: spans[Math.ceil(totalTraces * 0.95) - 1].latencyMs,
      sampledTraces: sampled.length,
      errorBudgetPct,
      payloadJson,
    }),
  });
  return { target: id, revision: 1 };
}
