import { type CapTableSandboxModel, Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

import { resolveSigningSecret } from "@/lib/api/v2/docusend-env";
import { visibleRooms } from "@/lib/multi-tier-vdr/access";
import {
  type Input,
  type Mutation,
  OperationError,
  type Workspace,
} from "@/lib/workspace-operations/endpoint";

import {
  type CapTableScenarioOutput,
  DEFAULT_SLIDER_BOUNDS,
  computeDeterministicScenario,
  computeGoldenCellParityHash,
  computeUsageEventHash,
  verifyUsageEventHash,
} from "./index";

const secret = () => resolveSigningSecret(["CAPTABLE_SANDBOX_SECRET"]);
const id = z.string().min(1).max(128);
const amount = (min: number, max: number) =>
  z
    .number()
    .finite()
    .min(min)
    .max(max)
    .refine((n) => new Prisma.Decimal(n).decimalPlaces() <= 2);
function slider(key: keyof typeof DEFAULT_SLIDER_BOUNDS) {
  const { min, max } = DEFAULT_SLIDER_BOUNDS[key];
  return amount(min, max);
}
const assumptions = z
  .object({
    name: z.string().trim().min(1).max(72),
    dataroomId: id,
    asOf: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .refine(
        (s) =>
          Number.isFinite(Date.parse(s)) &&
          new Date(s).toISOString().slice(0, 10) === s,
      ),
    shares: z.number().int().positive().max(1_000_000_000_000),
    preMoneyValuationUsd: slider("preMoneyValuationUsd"),
    newInvestmentUsd: slider("newInvestmentUsd"),
    optionPoolPct: slider("optionPoolPct"),
    revenueGrowthPct: slider("revenueGrowthPct"),
    grossMarginPct: slider("grossMarginPct"),
    baseArrUsd: amount(0.01, 1_000_000_000),
  })
  .strict();
type Scenario = z.infer<typeof assumptions>;
const revision = z
  .object({ id, version: z.number().int().positive() })
  .strict();
const auditFields = z
  .object({
    asOf: z.string(),
    shares: z.number(),
    baseArrUsd: z.number(),
    latestKey: id,
    pricePerShareUsd: z.string(),
  })
  .strict();

function calculate(values: Scenario) {
  const output = {
    ...computeDeterministicScenario(values),
    computedAt: values.asOf + "T00:00:00.000Z",
  };
  const pricePerShareUsd = new Prisma.Decimal(values.preMoneyValuationUsd)
    .div(values.shares)
    .toFixed(8, Prisma.Decimal.ROUND_HALF_UP);
  return {
    output,
    pricePerShareUsd,
    parity: computeGoldenCellParityHash(output),
  };
}
function totals(output: CapTableScenarioOutput) {
  const rows = [
    ["Post money USD", output.postMoneyValuationUsd],
    ["Investor percent", output.investorOwnershipPct],
    ["Pool percent", output.optionPoolDilutionPct],
    ["Existing percent", output.existingHoldersOwnershipPct],
    ...output.projections.flatMap((p) => [
      ["ARR USD year " + p.year, p.arrUsd],
      ["Gross profit USD year " + p.year, p.grossProfitUsd],
    ]),
  ];
  return (
    [
      "Metric,Total",
      ...rows.map(([label, n]) => label + "," + Number(n).toFixed(2)),
    ].join("\r\n") + "\r\n"
  );
}
async function checkRoom(
  { tx, teamId, role }: Workspace,
  room: string,
  writing: boolean,
) {
  // Tier changes take a shared parent lock. Serialize a model action with
  // policy changes, including first assignment when there is no policy yet.
  const records = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM "Dataroom" WHERE "teamId"=${teamId} AND id=${room} AND NOT "isFrozen" FOR UPDATE`;
  if (
    !records.length ||
    !(await tx.dataroom.findFirst({
      where: {
        id: room,
        teamId,
        isFrozen: false,
        ...visibleRooms(role, writing),
      },
      select: { id: true },
    }))
  )
    throw new OperationError(404, "ROOM_UNAVAILABLE");
}
function eventFor(
  ctx: Workspace,
  modelId: string,
  version: number,
  values: Scenario,
  parity: string,
  key: string,
  status: string,
) {
  return {
    teamId: ctx.teamId,
    modelId,
    actorId: ctx.userId,
    eventType:
      status === "ARCHIVED" ? "ARCHIVE" : version === 1 ? "CREATE" : "REVISE",
    units: 1,
    idempotencyKey: key,
    metadataJson: { version, parity, values },
  };
}
async function verified(ctx: Workspace, row: CapTableSandboxModel) {
  const {
    id,
    version,
    name,
    dataroomId,
    preMoneyValuationUsd,
    newInvestmentUsd,
    optionPoolPct,
    revenueGrowthPct,
    grossMarginPct,
  } = row;
  const { asOf, shares, baseArrUsd, latestKey, pricePerShareUsd } =
    auditFields.parse(row.boundsJson);
  const values = assumptions.parse({
    name,
    dataroomId,
    preMoneyValuationUsd,
    newInvestmentUsd,
    optionPoolPct,
    revenueGrowthPct,
    grossMarginPct,
    asOf,
    shares,
    baseArrUsd,
  });
  const fresh = calculate(values);
  const event = await ctx.tx.capTableSandboxUsageEvent.findUnique({
    where: {
      teamId_idempotencyKey: { teamId: ctx.teamId, idempotencyKey: latestKey },
    },
  });
  const expected = eventFor(
    ctx,
    id,
    version,
    values,
    fresh.parity,
    latestKey,
    row.status,
  );
  if (
    row.allowRawSheetExport ||
    fresh.parity !== row.goldenCellParityHash ||
    pricePerShareUsd !== fresh.pricePerShareUsd ||
    !isDeepStrictEqual(fresh.output, row.scenarioOutputJson) ||
    !event
  )
    throw new OperationError(409, "CALCULATION_MISMATCH");
  const { createdAt, id: eventId, eventHash, ...saved } = event;
  if (
    !isDeepStrictEqual(saved, expected) ||
    !verifyUsageEventHash(expected, eventHash, secret())
  )
    throw new OperationError(409, "EVENT_MISMATCH");
  return { id, version, values, pricePerShareUsd, output: fresh.output };
}
async function current(
  ctx: Workspace,
  ref: z.infer<typeof revision>,
  writing = false,
) {
  const row = await ctx.tx.capTableSandboxModel.findFirst({
    where: {
      id: ref.id,
      teamId: ctx.teamId,
      ownerId: ctx.userId,
      status: "ACTIVE",
      deletedAt: null,
    },
  });
  if (!row) throw new OperationError(404, "PRIVATE_SCENARIO_NOT_FOUND");
  if (row.version !== ref.version)
    throw new OperationError(409, "STALE_SCENARIO");
  await checkRoom(ctx, row.dataroomId, writing);
  return verified(ctx, row);
}
export async function read(ctx: Workspace, query: Input) {
  if (Object.keys(query).length) {
    const ref = z
      .object({
        id,
        version: z.coerce.number().int().positive(),
        export: z.literal("totals"),
      })
      .strict()
      .parse(query);
    const row = await current(ctx, ref);
    return { csv: totals(row.output) };
  }
  const rooms = await ctx.tx.dataroom.findMany({
    where: { teamId: ctx.teamId, isFrozen: false, ...visibleRooms(ctx.role) },
    select: { id: true, name: true },
    take: 100,
    orderBy: { id: "asc" },
  });
  const rows = await ctx.tx.capTableSandboxModel.findMany({
    where: {
      teamId: ctx.teamId,
      ownerId: ctx.userId,
      dataroomId: { in: rooms.map((r) => r.id) },
      status: "ACTIVE",
      deletedAt: null,
    },
    take: 25,
    orderBy: { updatedAt: "desc" },
  });
  const models = await Promise.all(rows.map((row) => verified(ctx, row)));
  return { rooms, models };
}
export async function write(ctx: Mutation, input: Input) {
  const { tx, teamId, userId, method, key } = ctx;
  const create = method === "POST",
    archive = method === "DELETE";
  const ref = create
    ? null
    : revision.parse({ id: input.id, version: input.version });
  const old = ref ? await current(ctx, ref, true) : null;
  let values: Scenario;
  if (archive && old) {
    revision.parse(input);
    values = old.values;
  } else if (old) {
    const parsed = revision
      .extend({ values: assumptions })
      .strict()
      .parse(input);
    values = parsed.values;
    if (values.dataroomId !== old.values.dataroomId)
      throw new OperationError(409, "ROOM_CHANGED");
  } else {
    values = assumptions.parse(input);
    await checkRoom(ctx, values.dataroomId, true);
  }
  const target = old?.id ?? randomUUID(),
    version = (old?.version ?? 0) + 1;
  const { output, pricePerShareUsd, parity } = calculate(values);
  const { asOf, shares, baseArrUsd, ...columns } = values;
  const status = archive ? "ARCHIVED" : "ACTIVE";
  const data = {
    ...columns,
    status,
    version,
    boundsJson: { asOf, shares, baseArrUsd, pricePerShareUsd, latestKey: key },
    scenarioOutputJson: {
      ...output,
      projections: output.projections.map((p) => ({ ...p })),
    },
    allowRawSheetExport: false,
    goldenCellParityHash: parity,
  };
  if (old)
    await tx.capTableSandboxModel.update({
      where: {
        id: target,
        teamId,
        ownerId: userId,
        status: "ACTIVE",
        version: old.version,
      },
      data,
    });
  else
    await tx.capTableSandboxModel.create({
      data: {
        ...data,
        id: target,
        ownerId: userId,
        teamId,
        idempotencyKey: key,
      },
    });
  const event = eventFor(ctx, target, version, values, parity, key, status);
  await tx.capTableSandboxUsageEvent.create({
    data: { ...event, eventHash: computeUsageEventHash(event, secret()) },
  });
  return { target, revision: version };
}
