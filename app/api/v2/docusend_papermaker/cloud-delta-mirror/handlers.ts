import { z, ZodError } from "zod";
import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import {
  CLOUD_MIRROR_PROVIDERS,
  CloudDeltaMirrorError,
  EnvConfigError,
  getDefaultCloudDeltaMirrorService,
  type CloudDeltaMirrorService,
} from "@/lib/cloud-delta-mirror";

const HEX_SHA256_REGEX = /^[a-f0-9]{64}$/i;

const dependencyEdgeSchema = z.object({
  from: z.string().min(1).max(200),
  to: z.string().min(1).max(200),
});

const getQuerySchema = z.object({
  teamId: z.string().min(1).max(128),
  jobId: z.string().min(1).max(128).optional(),
});

const createJobBodySchema = z.object({
  teamId: z.string().min(1).max(128),
  dataroomId: z.string().min(1).max(128),
  provider: z.enum(CLOUD_MIRROR_PROVIDERS),
  sourceUri: z.string().min(1).max(1024),
  oauthScopes: z.array(z.string().min(1).max(256)).min(1).max(32),
  lastChecksumHex: z
    .string()
    .regex(
      HEX_SHA256_REGEX,
      "lastChecksumHex must be a 64-character SHA-256 hex digest.",
    ),
  dependencyGraph: z.array(dependencyEdgeSchema).max(200).optional(),
  idempotencyKey: z.string().min(1).max(256).optional(),
});

const patchJobBodySchema = z.object({
  teamId: z.string().min(1).max(128),
  jobId: z.string().min(1).max(128),
  expectedVersion: z.number().int().positive(),
  action: z.enum([
    "DELTA_SYNC",
    "RECORD_FAILURE",
    "RESET_RETRY",
    "UPDATE_CONFIG",
  ]),
  nextChecksumHex: z
    .string()
    .regex(
      HEX_SHA256_REGEX,
      "nextChecksumHex must be a 64-character SHA-256 hex digest.",
    )
    .optional(),
  filePath: z.string().min(1).max(1024).optional(),
  materialChangeReason: z.string().min(1).max(500).optional(),
  oauthScopes: z.array(z.string().min(1).max(256)).min(1).max(32).optional(),
  dependencyGraph: z.array(dependencyEdgeSchema).max(200).optional(),
  status: z
    .enum(["ACTIVE", "PAUSED", "SYNCING", "BACKOFF", "DEGRADED", "FAILED"])
    .optional(),
  failureReason: z.string().min(1).max(500).optional(),
  idempotencyKey: z.string().min(1).max(256).optional(),
});

const deleteParamsSchema = z.object({
  teamId: z.string().min(1).max(128),
  jobId: z.string().min(1).max(128),
  idempotencyKey: z.string().min(1).max(256).optional(),
});

function jsonResponse(
  body: unknown,
  status: number,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...(extraHeaders ?? {}),
    },
  });
}

function handleError(error: unknown): Response {
  if (error instanceof ZodError) {
    return jsonResponse(
      {
        error: "VALIDATION_ERROR",
        message: "Request validation failed.",
        issues: error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
      400,
    );
  }
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      {
        error: error.code,
        message: error.message,
      },
      error.httpStatus,
    );
  }
  if (error instanceof EnvConfigError) {
    return jsonResponse(
      {
        error: error.code,
        message: error.message,
      },
      500,
    );
  }
  if (error instanceof CloudDeltaMirrorError) {
    const extraHeaders: Record<string, string> = {};
    if (
      error.httpStatus === 429 &&
      typeof error.details?.retryAfterSec === "number"
    ) {
      extraHeaders["retry-after"] = String(error.details.retryAfterSec);
    }
    return jsonResponse(
      {
        error: error.code,
        message: error.message,
        ...(error.details ? { details: error.details } : {}),
      },
      error.httpStatus,
      extraHeaders,
    );
  }
  return jsonResponse(
    {
      error: "INTERNAL_ERROR",
      message:
        error instanceof Error ? error.message : "Unexpected server error.",
    },
    500,
  );
}

async function parseJsonBody(
  request: Request,
): Promise<Record<string, unknown>> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new CloudDeltaMirrorError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new CloudDeltaMirrorError(
      400,
      "INVALID_JSON",
      "Request body must be a JSON object.",
    );
  }
  return raw as Record<string, unknown>;
}

export interface CloudDeltaMirrorHandlerDeps {
  getService?: () => CloudDeltaMirrorService;
  authDeps?: Partial<AuthDependencies>;
}

export function createCloudDeltaMirrorHandlers(
  deps: CloudDeltaMirrorHandlerDeps = {},
) {
  const getService = deps.getService ?? getDefaultCloudDeltaMirrorService;

  async function GET(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      const parsed = getQuerySchema.parse({
        teamId: url.searchParams.get("teamId") ?? "",
        jobId: url.searchParams.get("jobId") ?? undefined,
      });

      const auth = await requireTeamAuth({
        request,
        teamId: parsed.teamId,
        allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
        deps: deps.authDeps,
      });

      const service = getService();
      if (parsed.jobId) {
        const job = await service.getJob(auth.teamId, parsed.jobId);
        return jsonResponse(
          { job, degraded: service.isTenantDegraded(auth.teamId) },
          200,
        );
      }

      const result = await service.listJobs(auth.teamId);
      return jsonResponse(result, 200);
    } catch (error) {
      return handleError(error);
    }
  }

  async function POST(request: Request): Promise<Response> {
    try {
      const rawBody = await parseJsonBody(request);
      const parsed = createJobBodySchema.parse(rawBody);
      const headerIdempotencyKey = request.headers
        .get("idempotency-key")
        ?.trim();

      const auth = await requireTeamAuth({
        request,
        teamId: parsed.teamId,
        allowedRoles: ["ADMIN", "MANAGER"],
        deps: deps.authDeps,
      });

      const service = getService();
      const result = await service.createJob({
        teamId: auth.teamId,
        dataroomId: parsed.dataroomId,
        provider: parsed.provider,
        sourceUri: parsed.sourceUri,
        oauthScopes: parsed.oauthScopes,
        lastChecksumHex: parsed.lastChecksumHex.toLowerCase(),
        dependencyGraph: parsed.dependencyGraph,
        idempotencyKey: parsed.idempotencyKey ?? headerIdempotencyKey,
        actorId: auth.userId,
      });

      return jsonResponse(result, result.idempotentReplay ? 200 : 201);
    } catch (error) {
      return handleError(error);
    }
  }

  async function PATCH(request: Request): Promise<Response> {
    try {
      const rawBody = await parseJsonBody(request);
      const parsed = patchJobBodySchema.parse(rawBody);
      const headerIdempotencyKey = request.headers
        .get("idempotency-key")
        ?.trim();

      const auth = await requireTeamAuth({
        request,
        teamId: parsed.teamId,
        allowedRoles: ["ADMIN", "MANAGER"],
        deps: deps.authDeps,
      });

      const service = getService();
      const result = await service.patchJob({
        teamId: auth.teamId,
        jobId: parsed.jobId,
        expectedVersion: parsed.expectedVersion,
        action: parsed.action,
        nextChecksumHex: parsed.nextChecksumHex?.toLowerCase(),
        filePath: parsed.filePath,
        materialChangeReason: parsed.materialChangeReason,
        oauthScopes: parsed.oauthScopes,
        dependencyGraph: parsed.dependencyGraph,
        status: parsed.status,
        failureReason: parsed.failureReason,
        idempotencyKey: parsed.idempotencyKey ?? headerIdempotencyKey,
        actorId: auth.userId,
      });

      return jsonResponse(result, 200);
    } catch (error) {
      return handleError(error);
    }
  }

  async function DELETE(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      let input: Record<string, unknown> = {
        teamId: url.searchParams.get("teamId") ?? undefined,
        jobId: url.searchParams.get("jobId") ?? undefined,
        idempotencyKey:
          url.searchParams.get("idempotencyKey") ??
          request.headers.get("idempotency-key")?.trim() ??
          undefined,
      };
      if (!input.teamId || !input.jobId) {
        const bodyText = await request.text();
        if (bodyText.trim()) {
          try {
            const parsedBody = JSON.parse(bodyText) as Record<string, unknown>;
            input = {
              ...parsedBody,
              ...Object.fromEntries(
                Object.entries(input).filter(([, v]) => v !== undefined),
              ),
            };
          } catch {
            throw new CloudDeltaMirrorError(
              400,
              "INVALID_JSON",
              "Request body must be valid JSON.",
            );
          }
        }
      }

      const parsed = deleteParamsSchema.parse(input);
      const auth = await requireTeamAuth({
        request,
        teamId: parsed.teamId,
        allowedRoles: ["ADMIN", "MANAGER"],
        deps: deps.authDeps,
      });

      const service = getService();
      const result = await service.deleteJob({
        teamId: auth.teamId,
        jobId: parsed.jobId,
        actorId: auth.userId,
        idempotencyKey: parsed.idempotencyKey,
      });

      return jsonResponse(result, 200);
    } catch (error) {
      return handleError(error);
    }
  }

  return { GET, POST, PATCH, DELETE };
}

const defaultHandlers = createCloudDeltaMirrorHandlers();

export const GET = defaultHandlers.GET;
export const POST = defaultHandlers.POST;
export const PATCH = defaultHandlers.PATCH;
export const DELETE = defaultHandlers.DELETE;
