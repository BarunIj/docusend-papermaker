import { randomUUID } from "node:crypto";
import { ZodError } from "zod";

import {
  type AuthDependencies,
  AuthGuardError,
  requireTeamAuth,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  FEATURE_FLAGS_FEATURE_ID,
  FeatureFlagsError,
  type FeatureFlagsService,
  createAssignmentRequestSchema,
  deleteAssignmentRequestSchema,
  getDefaultFeatureFlagsService,
  listAssignmentsQuerySchema,
  updateAssignmentRequestSchema,
} from "@/lib/feature-flags";

export interface FeatureFlagsHandlerDeps {
  service?: FeatureFlagsService;
  authDeps?: Partial<AuthDependencies>;
}

function jsonResponse(
  body: Record<string, unknown>,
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
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      {
        error: {
          code: error.code,
          message: error.message,
        },
        featureId: FEATURE_FLAGS_FEATURE_ID,
      },
      error.httpStatus,
    );
  }

  if (error instanceof FeatureFlagsError) {
    const extraHeaders =
      error.retryAfterSec !== undefined
        ? { "retry-after": String(error.retryAfterSec) }
        : undefined;
    return jsonResponse(
      {
        error: {
          code: error.code,
          message: error.message,
          ...(error.retryAfterSec !== undefined
            ? { retryAfterSec: error.retryAfterSec }
            : {}),
        },
        featureId: FEATURE_FLAGS_FEATURE_ID,
      },
      error.httpStatus,
      extraHeaders,
    );
  }

  if (error instanceof EnvConfigError) {
    return jsonResponse(
      {
        error: {
          code: error.code,
          message: error.message,
        },
        featureId: FEATURE_FLAGS_FEATURE_ID,
      },
      error.httpStatus,
    );
  }

  if (error instanceof ZodError) {
    return jsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Request validation failed.",
          issues: error.issues,
        },
        featureId: FEATURE_FLAGS_FEATURE_ID,
      },
      400,
    );
  }

  return jsonResponse(
    {
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "An unexpected error occurred.",
      },
      featureId: FEATURE_FLAGS_FEATURE_ID,
    },
    500,
  );
}

async function parseJsonBody(
  request: Request,
): Promise<Record<string, unknown>> {
  const raw = await request.text();
  if (!raw.trim()) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new FeatureFlagsError(
        400,
        "INVALID_JSON_BODY",
        "Request body must be a JSON object.",
      );
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    if (error instanceof FeatureFlagsError) {
      throw error;
    }
    throw new FeatureFlagsError(
      400,
      "INVALID_JSON_BODY",
      "Request body contains malformed JSON.",
    );
  }
}

function resolveTeamId(
  queryTeamId: string | null,
  bodyTeamId?: string,
): string {
  const q = queryTeamId?.trim() || "";
  const b = bodyTeamId?.trim() || "";
  if (q && b && q !== b) {
    throw new FeatureFlagsError(
      400,
      "TEAM_ID_MISMATCH",
      "Query teamId and body teamId must match.",
    );
  }
  return b || q;
}

export async function handleGetFeatureFlags(
  request: Request,
  deps: FeatureFlagsHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsedQuery = listAssignmentsQuerySchema.parse({
      teamId: url.searchParams.get("teamId") ?? "",
      flagKey: url.searchParams.get("flagKey") ?? undefined,
      subjectKey: url.searchParams.get("subjectKey") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
    });

    await requireTeamAuth({
      request,
      teamId: parsedQuery.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? getDefaultFeatureFlagsService();
    const result = await service.listAssignments(parsedQuery);
    return jsonResponse(
      {
        featureId: result.featureId,
        teamId: result.teamId,
        items: result.items,
        degraded: result.degraded,
        circuitOpen: result.circuitOpen,
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePostFeatureFlags(
  request: Request,
  deps: FeatureFlagsHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const body = await parseJsonBody(request);
    const parsed = createAssignmentRequestSchema.parse(body);
    const teamId = resolveTeamId(url.searchParams.get("teamId"), parsed.teamId);

    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });

    const headerIdempotencyKey = request.headers.get("idempotency-key")?.trim();
    const idempotencyKey =
      parsed.idempotencyKey || headerIdempotencyKey || randomUUID();

    const service = deps.service ?? getDefaultFeatureFlagsService();
    const result = await service.assignFeatureFlag({
      teamId: auth.teamId,
      idempotencyKey,
      flagKey: parsed.flagKey,
      subjectKey: parsed.subjectKey,
      rolloutPct: parsed.rolloutPct,
      treatmentVariant: parsed.treatmentVariant,
      controlVariant: parsed.controlVariant,
      status: parsed.status,
      payloadJson: parsed.payloadJson,
      createdByUserId: auth.userId,
    });

    return jsonResponse(
      {
        featureId: FEATURE_FLAGS_FEATURE_ID,
        assignment: result.assignment,
        replayed: result.replayed,
        event: result.event,
      },
      result.replayed ? 200 : 201,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePatchFeatureFlags(
  request: Request,
  deps: FeatureFlagsHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const body = await parseJsonBody(request);
    const parsed = updateAssignmentRequestSchema.parse(body);
    const teamId = resolveTeamId(url.searchParams.get("teamId"), parsed.teamId);

    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? getDefaultFeatureFlagsService();
    const result = await service.updateAssignment(
      {
        teamId: auth.teamId,
        id: parsed.id,
        expectedVersion: parsed.expectedVersion,
        rolloutPct: parsed.rolloutPct,
        variant: parsed.variant,
        treatmentVariant: parsed.treatmentVariant,
        controlVariant: parsed.controlVariant,
        status: parsed.status,
        payloadJson: parsed.payloadJson,
      },
      auth.userId,
    );

    return jsonResponse(
      {
        featureId: FEATURE_FLAGS_FEATURE_ID,
        assignment: result.assignment,
        event: result.event,
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDeleteFeatureFlags(
  request: Request,
  deps: FeatureFlagsHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const body = await parseJsonBody(request);
    const parsed = deleteAssignmentRequestSchema.parse({
      teamId: body.teamId ?? url.searchParams.get("teamId") ?? undefined,
      id: body.id ?? url.searchParams.get("id") ?? "",
    });
    const teamId = resolveTeamId(url.searchParams.get("teamId"), parsed.teamId);

    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? getDefaultFeatureFlagsService();
    const result = await service.deleteAssignment(
      {
        teamId: auth.teamId,
        id: parsed.id,
      },
      auth.userId,
    );

    return jsonResponse(
      {
        featureId: FEATURE_FLAGS_FEATURE_ID,
        deleted: result.deleted,
        id: result.id,
        teamId: result.teamId,
        event: result.event,
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}
