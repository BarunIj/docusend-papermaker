import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
  type TeamMemberRole,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  ChineseWallError,
  ChineseWallIsolationService,
  createChineseWallPolicySchema,
  deleteChineseWallPolicySchema,
  listChineseWallPoliciesQuerySchema,
  updateChineseWallPolicySchema,
} from "@/lib/chinese-wall-isolation";

export interface ChineseWallHandlerDeps {
  service?: ChineseWallIsolationService;
  authDeps?: Partial<AuthDependencies>;
}

const DEFAULT_SERVICE = new ChineseWallIsolationService();

const READ_ROLES: TeamMemberRole[] = ["ADMIN", "MANAGER", "MEMBER"];
const WRITE_ROLES: TeamMemberRole[] = ["ADMIN", "MANAGER"];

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
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      { error: error.code, message: error.message },
      error.httpStatus,
    );
  }
  if (error instanceof ChineseWallError) {
    const headers: Record<string, string> = {};
    if (error.retryAfterSec !== undefined) {
      headers["retry-after"] = String(error.retryAfterSec);
    }
    return jsonResponse(
      { error: error.code, message: error.message },
      error.httpStatus,
      headers,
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
      message:
        error instanceof Error ? error.message : "Unexpected server error.",
    },
    500,
  );
}

async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new ChineseWallError(
      400,
      "VALIDATION_ERROR",
      "Request body must be valid JSON.",
    );
  }
}

export async function handleGetChineseWallPolicies(
  request: Request,
  deps: ChineseWallHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = listChineseWallPoliciesQuerySchema.safeParse({
      teamId: url.searchParams.get("teamId") ?? "",
      dataroomId: url.searchParams.get("dataroomId") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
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

    const service = deps.service ?? DEFAULT_SERVICE;
    const policies = await service.listPolicies(parsed.data, auth.teamId);
    const degraded = policies.some((policy) => policy.status === "DEGRADED");

    return jsonResponse({ policies, degraded }, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handleCreateChineseWallPolicy(
  request: Request,
  deps: ChineseWallHandlerDeps = {},
): Promise<Response> {
  try {
    const rawBody = await readJsonBody(request);
    const parsed = createChineseWallPolicySchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: "VALIDATION_ERROR",
          message: "Invalid request payload.",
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

    const service = deps.service ?? DEFAULT_SERVICE;
    const result = await service.createPolicy(parsed.data, {
      userId: auth.userId,
      teamId: auth.teamId,
    });

    return jsonResponse(result, result.idempotentReplay ? 200 : 201);
  } catch (error) {
    return handleError(error);
  }
}

export async function handleUpdateChineseWallPolicy(
  request: Request,
  deps: ChineseWallHandlerDeps = {},
): Promise<Response> {
  try {
    const rawBody = await readJsonBody(request);
    const parsed = updateChineseWallPolicySchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: "VALIDATION_ERROR",
          message: "Invalid update payload.",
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

    const service = deps.service ?? DEFAULT_SERVICE;
    const result = await service.updatePolicy(parsed.data, {
      userId: auth.userId,
      teamId: auth.teamId,
    });

    return jsonResponse(result, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDeleteChineseWallPolicy(
  request: Request,
  deps: ChineseWallHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    let candidate: unknown;
    const queryTeamId = url.searchParams.get("teamId");
    const queryId = url.searchParams.get("id");
    const queryExpectedVersion = url.searchParams.get("expectedVersion");

    if (queryTeamId || queryId) {
      candidate = {
        teamId: queryTeamId ?? "",
        id: queryId ?? "",
        expectedVersion:
          queryExpectedVersion !== null
            ? Number(queryExpectedVersion)
            : undefined,
      };
    } else {
      candidate = await readJsonBody(request);
    }

    const parsed = deleteChineseWallPolicySchema.safeParse(candidate);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: "VALIDATION_ERROR",
          message: "Invalid delete parameters.",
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

    const service = deps.service ?? DEFAULT_SERVICE;
    const result = await service.deletePolicy(parsed.data, {
      userId: auth.userId,
      teamId: auth.teamId,
    });

    return jsonResponse(result, 200);
  } catch (error) {
    return handleError(error);
  }
}
