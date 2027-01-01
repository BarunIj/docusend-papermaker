import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { visibleRooms } from "@/lib/multi-tier-vdr/access";
import {
  type Input,
  type Mutation,
  OperationError,
  type Workspace,
} from "@/lib/workspace-operations/endpoint";
import {
  bytes,
  digest,
  pdfPages,
  versionFields,
} from "@/lib/workspace-operations/pdf-source";
import { sealed, verified } from "@/lib/workspace-operations/proof";

const domain = "metric-drift-scanner";
const ref = z
  .object({ id: z.string().uuid(), version: z.number().int().positive() })
  .strict();

const metrics = z.enum(["ARR", "MRR", "Revenue", "EBITDA"]);
const key = z.string().min(1).max(128);
const command = z
  .object({ first: key, second: key, metric: metrics })
  .strict()
  .refine((r) => r.first !== r.second);
const rates = z
  .object({
    period: z.string().min(4),
    asOf: z.string().datetime(),
    source: z.string().min(1).max(100),
    usd: z.record(z.string().regex(/^\d{1,6}(\.\d{1,10})?$/)),
  })
  .strict();
const Decimal = Prisma.Decimal;
function rateTable() {
  try {
    return rates.parse(JSON.parse(process.env.WORKSPACE_METRIC_FX ?? ""));
  } catch {
    throw new OperationError(409, "RATES_UNAVAILABLE");
  }
}
async function sources({ tx, teamId, role }: Workspace, write = false) {
  const files = await tx.dataroomDocument.findMany({
    where: {
      dataroom: { teamId, isFrozen: false, ...visibleRooms(role, write) },
      document: { teamId },
    },
    select: {
      id: true,
      dataroomId: true,
      dataroom: { select: { name: true } },
      document: {
        select: {
          id: true,
          name: true,
          versions: {
            where: { isPrimary: true },
            select: versionFields,
            take: 2,
          },
        },
      },
    },
    orderBy: { id: "asc" },
    take: 100,
  });
  return files.flatMap((f) => {
    const v = f.document.versions[0];
    return f.document.versions.length === 1 &&
      ["pdf", "sheet", "xlsx", "csv"].includes(v.type ?? "")
      ? [
          {
            id: f.id,
            roomId: f.dataroomId,
            doc: f.document.id,
            name: f.dataroom.name + " / " + f.document.name,
            v,
          },
        ]
      : [];
  });
}
type File = Awaited<ReturnType<typeof sources>>[number];
type RecordLine = { text: string; location: string; box: number[] };
async function sheet(b: Buffer) {
  const x = await import("xlsx");
  const rows: RecordLine[] = [];
  if (b.length > 2097152) throw new OperationError(422, "SHEET_LIMIT");
  const book = x.read(new Uint8Array(b), {
    type: "array",
    sheetRows: 1001,
    raw: true,
    cellFormula: true,
  });
  if (book.SheetNames.length > 8) throw new OperationError(422, "SHEET_LIMIT");
  for (const name of book.SheetNames) {
    const s = book.Sheets[name];
    const range = x.utils.decode_range(s["!fullref"] ?? s["!ref"] ?? "A1");
    if (range.e.r >= 1000 || range.e.c >= 32)
      throw new OperationError(422, "SHEET_LIMIT");
    for (let r = range.s.r; r <= range.e.r; r++) {
      const row: string[] = [],
        addresses: string[] = [];
      let formula = false;
      for (let c = range.s.c; c <= range.e.c; c++) {
        const address = x.utils.encode_cell({ r, c });
        const cell = s[address];
        if (cell?.f) formula = true;
        if (cell && cell.v != null) {
          row.push(String(cell.v));
          addresses.push(address);
        }
      }
      if (row.length && !formula)
        rows.push({
          text: row.join(" "),
          location: name + "!" + addresses.join(","),
          box: [],
        });
    }
  }
  return rows;
}
async function extract(f: File, b: Buffer, metric: string) {
  const rows: RecordLine[] =
    f.v.type === "pdf"
      ? (await pdfPages(b)).flatMap((p) =>
          p.lines.map((l) => ({
            text: l.text,
            box: l.box,
            location: "Page " + l.page,
          })),
        )
      : await sheet(b);
  const matches = rows.flatMap((r) => {
    const m = r.text
      .trim()
      .match(
        /^(ARR|MRR|Revenue|EBITDA)\s*[:|]?\s*(FY\s?20\d{2}|20\d{2}(?:[- ]Q[1-4])?)\s*[:|]?\s*(USD|EUR|INR|GBP|\$|€|£|₹)\s*(-?(?:\d{1,3}(?:,\d{3})+|\d{1,14})(?:\.\d{1,8})?)\s*(K|M|B|million|billion|thousand)?$/i,
      );
    if (!m || m[1].toLowerCase() !== metric.toLowerCase()) return [];
    const unit = (m[5] ?? "").toLowerCase();
    const factor = unit.startsWith("m")
      ? 1000000
      : unit.startsWith("b")
        ? 1000000000
        : unit
          ? 1000
          : 1;
    const symbols: Record<string, string> = {
      $: "USD",
      "€": "EUR",
      "£": "GBP",
      "₹": "INR",
    };
    const currency = symbols[m[3]] ?? m[3].toUpperCase();
    return [
      {
        ...r,
        name: f.name,
        version: f.v.versionNumber,
        period: m[2].toUpperCase().replace(/\s/g, "").replace("-", ""),
        currency,
        amount: new Decimal(m[4].replaceAll(",", "")).mul(factor).toFixed(),
      },
    ];
  });
  if (matches.length !== 1)
    throw new OperationError(422, "AMBIGUOUS_OR_MISSING_SOURCE");
  return matches[0];
}
function normalize(
  value: Awaited<ReturnType<typeof extract>>,
  rates: ReturnType<typeof rateTable>,
) {
  const rate = value.currency === "USD" ? "1" : rates.usd[value.currency];
  if (
    !rate ||
    new Decimal(rate).lte(0) ||
    value.period !== rates.period ||
    Date.parse(rates.asOf) > Date.now()
  )
    throw new OperationError(409, "RATE_MISMATCH");
  return {
    ...value,
    rate,
    usd: new Decimal(value.amount)
      .mul(rate)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      .toFixed(2),
  };
}
async function compare(teamId: string, a: File, b: File, metric: string) {
  const table = rateTable();
  const [l, r] = await Promise.all([bytes(teamId, a.v), bytes(teamId, b.v)]);
  const x = await extract(a, l, metric),
    y = await extract(b, r, metric);
  if (x.period !== y.period) throw new OperationError(409, "PERIOD_MISMATCH");
  const left = normalize(x, table),
    right = normalize(y, table);
  const delta = new Decimal(right.usd).minus(left.usd);
  const pct =
    left.usd === "0.00"
      ? null
      : delta
          .div(new Decimal(left.usd).abs())
          .mul(100)
          .toDecimalPlaces(4)
          .toFixed();
  return {
    first: a.id,
    second: b.id,
    left,
    right,
    delta: delta.toFixed(2),
    pct,
    source: table.source,
    asOf: table.asOf,
    authority: sealed("conversion", {
      table,
      ids: [a.v.id, b.v.id],
      hash: [digest(l), digest(r)],
    }).auditChecksum,
  };
}
export async function read(ctx: Workspace, raw: Input) {
  z.object({}).strict().parse(raw);
  const list = await sources(ctx);
  const documents = list.map(({ id, name, roomId }) => ({ id, name, roomId }));
  const rows = await ctx.tx.metricDriftScan.findMany({
    where: {
      teamId: ctx.teamId,
      roomId: { in: documents.map((d) => d.roomId) },
      status: { not: "ARCHIVED" },
    },
    take: 5,
    orderBy: { createdAt: "desc" },
  });
  const reports = [];
  for (const row of rows) {
    const { id, version, status, metricName, payloadJson } = verified(
      domain,
      row,
    );
    const result = payloadJson as Awaited<ReturnType<typeof compare>>;
    const a = list.find(
        (f) =>
          f.id === result.first &&
          f.roomId === row.roomId &&
          f.doc === row.sourceDocId,
      ),
      b = list.find(
        (f) =>
          f.id === result.second &&
          f.roomId === row.roomId &&
          f.doc === row.comparisonDocId,
      );
    if (!a || !b) continue;
    let valid = false;
    try {
      valid =
        (await compare(ctx.teamId, a, b, metricName)).authority ===
        result.authority;
    } catch (e) {
      if (!(e instanceof OperationError)) throw e;
    }
    reports.push({
      id,
      version,
      status,
      metric: metricName,
      result: valid ? result : null,
    });
  }
  return { documents, reports, metrics: metrics.options };
}
export async function write(ctx: Mutation, raw: Input) {
  const { tx, teamId, method } = ctx;
  const v =
    method === "POST"
      ? null
      : method === "PATCH"
        ? ref
            .extend({ decision: z.enum(["CONFIRMED", "DISMISSED"]) })
            .parse(raw)
        : ref.parse(raw);
  const old = v
    ? await tx.metricDriftScan.findFirst({
        where: { id: v.id, teamId, status: { not: "ARCHIVED" } },
      })
    : null;
  if (v && (!old || verified(domain, old).version !== v.version))
    throw new OperationError(409, "STALE_SCAN");
  const prior = old?.payloadJson as
    | Awaited<ReturnType<typeof compare>>
    | undefined;
  const { first, second, metric } =
    old && prior
      ? { first: prior.first, second: prior.second, metric: old.metricName }
      : command.parse(raw);
  const list = await sources(ctx, true),
    a = list.find((f) => f.id === first),
    b = list.find((f) => f.id === second);
  if (!a || !b || a.roomId !== b.roomId || a.doc === b.doc)
    throw new OperationError(404, "PAIR_UNAVAILABLE");
  const scan =
    method === "DELETE" ? prior! : await compare(teamId, a, b, metric);
  if (prior && scan.authority !== prior.authority)
    throw new OperationError(409, "SOURCE_OR_RATES_CHANGED");
  const state = v
    ? "decision" in v
      ? String(v.decision)
      : "ARCHIVED"
    : scan.delta === "0.00"
      ? "MATCH"
      : "DIFFERENCE";
  const data = sealed(domain, {
    id: old?.id ?? randomUUID(),
    teamId,
    roomId: a.roomId,
    idempotencyKey: old?.idempotencyKey ?? ctx.key,
    metricName: metric,
    sourceDocId: a.doc,
    comparisonDocId: b.doc,
    variancePct: Number(scan.pct ?? 0),
    status: state,
    version: (v?.version ?? 0) + 1,
    payloadJson: scan,
    createdByUserId: ctx.userId,
  });
  if (v)
    await tx.metricDriftScan.update({
      where: { id: v.id, version: v.version, teamId },
      data,
    });
  else await tx.metricDriftScan.create({ data });
  return { target: data.id, revision: data.version };
}
