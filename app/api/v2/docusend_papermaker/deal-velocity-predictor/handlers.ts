import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
  type TeamMemberRole,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  createDealVelocityPredictionSchema,
  defaultDealVelocityPredictorService,
  deleteDealVelocityPredictionSchema,
  listDealVelocityPredictionsQuerySchema,
  updateDealVelocityPredictionSchema,
  DealVelocityPredictorError,
  type DealVelocityPredictorService,
} from "@/lib/deal-velocity-predictor";

export interface DealVelocityHandlerDependencies {
  service?: DealVelocityPredictorService;
  authDeps?: Partial<AuthDependencies>;
}

const READ_ROLES: TeamMemberRole[] = ["ADMIN", "MANAGER", "MEMBER"];
const WRITE_ROLES: TeamMemberRole[] = ["ADMIN", "MANAGER", "MEMBER"];
const DELETE_ROLES: TeamMemberRole[] = ["ADMIN", "MANAGER"];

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
      { error: error.code, message: error.message },
      error.httpStatus,
    );
  }
  if (error instanceof DealVelocityPredictorError) {
    const extra: Record<string, string> = {};
    if (error.retryAfterSec !== undefined) {
      extra["retry-after"] = String(error.retryAfterSec);
    }
    return jsonResponse(
      { error: error.code, message: error.message },
      error.httpStatus,
      extra,
    );
  }
  if (error instanceof EnvConfigError) {
    return jsonResponse(
      { error: error.code, message: error.message },
      error.httpStatus,
    );
  }
  return jsonResponse(
    {
      error: "INTERNAL_ERROR",
      message: "An unexpected error occurred.",
    },
    500,
  );
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new DealVelocityPredictorError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
}

export async function handleGet(
  request: Request,
  deps: DealVelocityHandlerDependencies = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = listDealVelocityPredictionsQuerySchema.safeParse({
      teamId: url.searchParams.get("teamId") ?? "",
      dealId: url.searchParams.get("dealId") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
    });

    if (!parsed.success) {
      return jsonResponse(
        {
          error: "VALIDATION_ERROR",
          message: "Invalid query parameters.",
          issues: parsed.error.issues,
        },
        400,
      );
    }

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: READ_ROLES,
      deps: deps.authDeps,
    });

    const service = deps.service ?? defaultDealVelocityPredictorService;
    const items = await service.listPredictions({
      teamId: auth.teamId,
      dealId: parsed.data.dealId,
      status: parsed.data.status,
      limit: parsed.data.limit,
    });

    return jsonResponse(
      {
        teamId: auth.teamId,
        count: items.length,
        items,
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePost(
  request: Request,
  deps: DealVelocityHandlerDependencies = {},
): Promise<Response> {
  try {
    const rawBody = await parseJsonBody(request);
    const parsed = createDealVelocityPredictionSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: "VALIDATION_ERROR",
          message: "Invalid prediction creation payload.",
          issues: parsed.error.issues,
        },
        400,
      );
    }

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: WRITE_ROLES,
      deps: deps.authDeps,
    });

    const service = deps.service ?? defaultDealVelocityPredictorService;
    const result = await service.createPrediction({
      teamId: auth.teamId,
      actorUserId: auth.userId,
      input: {
        idempotencyKey: parsed.data.idempotencyKey,
        dealId: parsed.data.dealId,
        signals: parsed.data.signals,
        notes: parsed.data.notes,
      },
    });

    const statusCode = result.deduplicated || result.degraded ? 200 : 201;
    return jsonResponse(
      {
        prediction: result.record,
        event: result.event,
        deduplicated: result.deduplicated,
        degraded: result.degraded,
      },
      statusCode,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePatch(
  request: Request,
  deps: DealVelocityHandlerDependencies = {},
): Promise<Response> {
  try {
    const rawBody = await parseJsonBody(request);
    const parsed = updateDealVelocityPredictionSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: "VALIDATION_ERROR",
          message: "Invalid prediction update payload.",
          issues: parsed.error.issues,
        },
        400,
      );
    }

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: WRITE_ROLES,
      deps: deps.authDeps,
    });

    const service = deps.service ?? defaultDealVelocityPredictorService;
    const result = await service.updatePrediction({
      teamId: auth.teamId,
      input: {
        id: parsed.data.id,
        expectedVersion: parsed.data.expectedVersion,
        status: parsed.data.status,
        signals: parsed.data.signals,
        notes: parsed.data.notes,
      },
    });

    return jsonResponse(
      {
        prediction: result.record,
        event: result.event,
        degraded: result.degraded,
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDelete(
  request: Request,
  deps: DealVelocityHandlerDependencies = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    let candidateTeamId = url.searchParams.get("teamId") ?? undefined;
    let candidateId = url.searchParams.get("id") ?? undefined;

    if (!candidateTeamId || !candidateId) {
      const contentType = request.headers.get("content-type") ?? "";
      if (contentType.includes("application/json")) {
        const body = (await parseJsonBody(request)) as Record<string, unknown>;
        candidateTeamId =
          candidateTeamId ??
          (typeof body.teamId === "string" ? body.teamId : undefined);
        candidateId =
          candidateId ?? (typeof body.id === "string" ? body.id : undefined);
      }
    }

    const parsed = deleteDealVelocityPredictionSchema.safeParse({
      teamId: candidateTeamId ?? "",
      id: candidateId ?? "",
    });
    if (!parsed.success) {
      return jsonResponse(
        {
          error: "VALIDATION_ERROR",
          message: "Valid teamId and id are required.",
          issues: parsed.error.issues,
        },
        400,
      );
    }

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: DELETE_ROLES,
      deps: deps.authDeps,
    });

    const service = deps.service ?? defaultDealVelocityPredictorService;
    const result = await service.deletePrediction({
      teamId: auth.teamId,
      id: parsed.data.id,
    });

    return jsonResponse(
      {
        deleted: result.deleted,
        id: parsed.data.id,
        event: result.event,
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}
