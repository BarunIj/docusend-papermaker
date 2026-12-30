import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { ZodError } from "zod";

import {
  AuthGuardError,
  type AuthenticatedTeamContext,
  type TeamMemberRole,
  requireTeamAuth,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import prisma from "@/lib/prisma";

import { type Observation, measure } from "./measure";

export class OperationError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

export type Workspace = AuthenticatedTeamContext & {
  tx: Prisma.TransactionClient;
};
export type Mutation = Workspace & { key: string; method: string };
export type Acknowledgement = {
  target: string;
  revision: number;
  // Trusted server-side cost. Only committed writes contribute to usage.
  units?: number;
};
export type Input = Record<string, unknown>;

type Operation = {
  contract?: 1;
  feature: string;
  readers?: TeamMemberRole[];
  writers?: TeamMemberRole[];
  read: (ctx: Workspace, query: Input) => Promise<unknown>;
  write: (ctx: Mutation, body: Input) => Promise<Acknowledgement>;
};

const identifier = /^[a-zA-Z0-9._:-]{1,128}$/;
const maxBytes = 32768;
async function input(request: Request): Promise<Input> {
  if (
    !/^application\/json(?:;|$)/i.test(
      request.headers.get("content-type") ?? "",
    )
  )
    throw new OperationError(415, "JSON_REQUIRED");
  if (Number(request.headers.get("content-length")) > maxBytes)
    throw new OperationError(413, "BODY_TOO_LARGE");
  const reader = request.body?.getReader();
  if (!reader) throw new OperationError(400, "INVALID_BODY");
  const data = new Uint8Array(maxBytes);
  let size = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    if (size + part.value.length > maxBytes) {
      await reader.cancel();
      throw new OperationError(413, "BODY_TOO_LARGE");
    }
    data.set(part.value, size);
    size += part.value.length;
  }
  try {
    const parsed: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(0, size)),
    );
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      return parsed as Input;
  } catch {
    throw new OperationError(400, "MALFORMED_JSON");
  }
  throw new OperationError(400, "INVALID_BODY");
}

function result(value: unknown, status = 200) {
  return Response.json(value, {
    status,
    headers: {
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      ...(status === 429 ? { "retry-after": "60" } : {}),
    },
  });
}

export function workspaceEndpoint(spec: Operation) {
  return async function run(request: Request): Promise<Response> {
    const start = performance.now();
    let metric: Observation | undefined;
    try {
      const url = new URL(request.url);
      const { method } = request;
      const read = method === "GET";
      const origin = request.headers.get("origin");
      const configured = process.env.NEXTAUTH_URL;
      if (
        !read &&
        ((origin && origin !== new URL(configured || url.origin).origin) ||
          request.headers.get("sec-fetch-site") === "cross-site")
      )
        throw new OperationError(403, "ORIGIN_DENIED");
      const query = Object.fromEntries(url.searchParams);
      if (Array.from(url.searchParams).length !== Object.keys(query).length)
        throw new OperationError(400, "DUPLICATE_PARAMETER");
      const body = read ? query : await input(request);
      const teamId = query.teamId ?? body.teamId;
      if (
        typeof teamId !== "string" ||
        !identifier.test(teamId) ||
        (body.teamId !== undefined && body.teamId !== teamId)
      )
        throw new OperationError(400, "INVALID_TEAM");
      if (!read && Object.keys(query).some((k) => k !== "teamId"))
        throw new OperationError(400, "UNEXPECTED_QUERY");
      const auth = await requireTeamAuth({
        request,
        teamId,
        allowedRoles: (read ? spec.readers : spec.writers) ?? ["ADMIN"],
      });
      delete body.teamId;
      const key = request.headers.get("idempotency-key") ?? "";
      if (!read && (!identifier.test(key) || key.length < 8))
        throw new OperationError(400, "IDEMPOTENCY_KEY_REQUIRED");
      const { feature } = spec;
      // One shared row per team and feature, independent of server instance.
      // Charge malformed domain commands and replays too, even on rollback.
      const [window] = await prisma.$queryRaw<
        { count: number; blocked: boolean }[]
      >`
        INSERT INTO "WorkspaceWindow" ("teamId","feature","start","count") VALUES (${teamId},${feature},now(),1)
        ON CONFLICT ("teamId","feature") DO UPDATE SET
        "count" = CASE WHEN "WorkspaceWindow"."start" <= now() - interval '1 minute' THEN 1 ELSE LEAST("WorkspaceWindow"."count"+1,121) END,
        "start" = CASE WHEN "WorkspaceWindow"."start" <= now() - interval '1 minute' THEN now() ELSE "WorkspaceWindow"."start" END
        RETURNING "count", "resumeAt" > now() AS blocked`;
      metric = {
        teamId,
        feature,
        verb: method,
        start,
        status: 503,
        units: 0,
        blocked: window.blocked,
      };
      if (window.blocked) throw new OperationError(503, "SERVICE_COOLDOWN");
      if (
        spec.contract &&
        body.schemaVersion !== undefined &&
        body.schemaVersion !== (read ? "1" : 1)
      )
        throw new OperationError(400, "SCHEMA_VERSION");
      if (spec.contract) delete body.schemaVersion;
      if (window.count > 120)
        throw new OperationError(429, "RATE_LIMIT_EXCEEDED");

      let committedUnits = 0;
      const response = await prisma.$transaction(async (tx) => {
        // Serialize writes for a workspace feature before checking the receipt.
        // FOR SHARE also prevents membership revocation racing the commit.
        if (!read)
          await tx.$queryRaw`SELECT "count" FROM "WorkspaceWindow" WHERE "teamId"=${teamId} AND "feature"=${feature} FOR UPDATE`;
        const members = await tx.$queryRaw<
          { role: string }[]
        >`SELECT "role" FROM "UserTeam" WHERE "teamId"=${teamId} AND "userId"=${auth.userId} AND "status"='ACTIVE' AND "blockedAt" IS NULL FOR SHARE`;
        if (members[0]?.role !== auth.role)
          throw new OperationError(403, "MEMBERSHIP_CHANGED");
        if (read) return result(await spec.read({ ...auth, tx }, body));
        const digest = createHash("sha256")
          .update(JSON.stringify([method, body]))
          .digest("hex");
        const where = { teamId, feature, key };
        const existing = await tx.workspaceReceipt.findUnique({
          where: { teamId_feature_key: where },
        });
        if (existing) {
          if (existing.actorId !== auth.userId || existing.digest !== digest)
            throw new OperationError(409, "KEY_REUSED");
          return result({
            target: existing.target,
            revision: existing.revision,
            replayed: true,
          });
        }
        const {
          target,
          revision,
          units = 1,
        } = await spec.write({ ...auth, tx, key, method }, body);
        // WorkspaceSpan.units is a PostgreSQL integer. Refuse an invalid
        // charge before the mutation or its receipt can commit.
        if (!Number.isInteger(units) || units < 0 || units > 2_147_483_647)
          throw new OperationError(503, "INVALID_METERING_UNITS");
        committedUnits = units;
        await tx.workspaceReceipt.create({
          data: { ...where, digest, actorId: auth.userId, target, revision },
        });
        return result(
          { target, revision, replayed: false },
          method === "POST" ? 201 : 200,
        );
      });
      metric.status = response.status;
      metric.units = committedUnits;
      return response;
    } catch (err) {
      const [status, code] =
        err instanceof OperationError
          ? [err.status, err.code]
          : err instanceof AuthGuardError
            ? [err.httpStatus, err.code]
            : err instanceof ZodError
              ? [400, "INVALID_INPUT"]
              : err instanceof EnvConfigError
                ? [503, "SIGNING_UNAVAILABLE"]
                : err instanceof Prisma.PrismaClientKnownRequestError &&
                    ["P2002", "P2025", "P2034"].includes(err.code)
                  ? [409, "VERSION_CONFLICT"]
                  : [503, "STORAGE_UNAVAILABLE"];
      if (metric) metric.status = status;
      return result(
        {
          error: {
            code,
            retryable: status === 429 || status === 503,
            correlation_id: randomUUID(),
          },
        },
        status,
      );
    } finally {
      if (metric) await measure(metric);
    }
  };
}
