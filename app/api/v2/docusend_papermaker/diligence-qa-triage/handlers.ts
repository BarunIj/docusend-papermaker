import {
  type AuthDependencies,
  AuthGuardError,
  requireTeamAuth,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  createDiligenceQaTriageSchema,
  deleteDiligenceQaTriageQuerySchema,
  listDiligenceQaTriageQuerySchema,
  updateDiligenceQaTriageSchema,
} from "@/lib/diligence-qa-triage/schema";
import { DiligenceQaTriageService } from "@/lib/diligence-qa-triage/service";
import { DiligenceQaTriageError } from "@/lib/diligence-qa-triage/types";

export interface RouteHandlerDependencies {
  service?: DiligenceQaTriageService;
  authDeps?: Partial<AuthDependencies>;
}

const defaultService = new DiligenceQaTriageService();

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...(extraHeaders ?? {}),
    },
  });
}

function handleError(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      { error: { code: error.code, message: error.message } },
      error.httpStatus,
    );
  }
  if (error instanceof DiligenceQaTriageError) {
    const headers: Record<string, string> = {};
    if (
      error.httpStatus === 429 &&
      typeof error.details?.retryAfterSec === "number"
    ) {
      headers["Retry-After"] = String(error.details.retryAfterSec);
    }
    return jsonResponse(
      {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
        },
      },
      error.httpStatus,
      headers,
    );
  }
  if (error instanceof EnvConfigError) {
    return jsonResponse(
      { error: { code: error.code, message: error.message } },
      error.httpStatus,
    );
  }
  return jsonResponse(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred.",
      },
    },
    500,
  );
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new DiligenceQaTriageError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
}

export async function handleGet(
  request: Request,
  deps: RouteHandlerDependencies = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = listDiligenceQaTriageQuerySchema.safeParse({
      teamId: url.searchParams.get("teamId") ?? "",
      bidderGroupId: url.searchParams.get("bidderGroupId") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
    });
    if (!parsed.success) {
      return jsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid query parameters.",
            issues: parsed.error.issues,
          },
        },
        400,
      );
    }

    await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? defaultService;
    const result = await service.list(parsed.data);
    return jsonResponse(
      {
        items: result.records,
        sla: result.sla,
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePost(
  request: Request,
  deps: RouteHandlerDependencies = {},
): Promise<Response> {
  try {
    const rawBody = await parseJsonBody(request);
    const parsed = createDiligenceQaTriageSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid request payload.",
            issues: parsed.error.issues,
          },
        },
        400,
      );
    }

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? defaultService;
    const result = await service.create(auth.userId, parsed.data);
    return jsonResponse(
      {
        item: result.record,
        deduplicated: result.deduplicated,
        sla: result.sla,
        event: result.event,
      },
      result.deduplicated ? 200 : 201,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePatch(
  request: Request,
  deps: RouteHandlerDependencies = {},
): Promise<Response> {
  try {
    const rawBody = await parseJsonBody(request);
    const parsed = updateDiligenceQaTriageSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid update payload.",
            issues: parsed.error.issues,
          },
        },
        400,
      );
    }

    await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? defaultService;
    const result = await service.update(parsed.data);
    return jsonResponse(
      {
        item: result.record,
        event: result.event,
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDelete(
  request: Request,
  deps: RouteHandlerDependencies = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = deleteDiligenceQaTriageQuerySchema.safeParse({
      teamId: url.searchParams.get("teamId") ?? "",
      id: url.searchParams.get("id") ?? "",
    });
    if (!parsed.success) {
      return jsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid delete query parameters.",
            issues: parsed.error.issues,
          },
        },
        400,
      );
    }

    await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? defaultService;
    const result = await service.delete(parsed.data.id, parsed.data.teamId);
    return jsonResponse(result, 200);
  } catch (error) {
    return handleError(error);
  }
}
