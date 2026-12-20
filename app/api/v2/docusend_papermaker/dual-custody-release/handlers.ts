import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  createDualCustodyReleaseSchema,
  deleteDualCustodyReleaseSchema,
  listDualCustodyReleaseQuerySchema,
  updateDualCustodyReleaseSchema,
} from "@/lib/dual-custody-release/schema";
import {
  DualCustodyReleaseService,
  DualCustodyServiceError,
} from "@/lib/dual-custody-release/service";

export interface DualCustodyHandlerDeps {
  service?: DualCustodyReleaseService;
  authDeps?: Partial<AuthDependencies>;
}

const defaultService = new DualCustodyReleaseService();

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
      { error: error.code, message: error.message },
      error.httpStatus,
    );
  }
  if (error instanceof DualCustodyServiceError) {
    const extra: Record<string, string> = {};
    if (error.retryAfterSec !== undefined) {
      extra["Retry-After"] = String(error.retryAfterSec);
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
    return null;
  }
}

export async function handleGet(
  request: Request,
  deps: DualCustodyHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = listDualCustodyReleaseQuerySchema.safeParse({
      teamId: url.searchParams.get("teamId") ?? "",
      folderId: url.searchParams.get("folderId") ?? undefined,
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
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? defaultService;
    const records = await service.list(parsed.data, auth.teamId);
    return jsonResponse({ data: records }, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePost(
  request: Request,
  deps: DualCustodyHandlerDeps = {},
): Promise<Response> {
  try {
    const body = await parseJsonBody(request);
    if (body === null) {
      return jsonResponse(
        { error: "INVALID_JSON", message: "Request body must be valid JSON." },
        400,
      );
    }

    const parsed = createDualCustodyReleaseSchema.safeParse(body);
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
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? defaultService;
    const result = await service.create(parsed.data, {
      userId: auth.userId,
      teamId: auth.teamId,
    });

    return jsonResponse(
      {
        data: result.record,
        deduplicated: result.deduplicated,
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
  deps: DualCustodyHandlerDeps = {},
): Promise<Response> {
  try {
    const body = await parseJsonBody(request);
    if (body === null) {
      return jsonResponse(
        { error: "INVALID_JSON", message: "Request body must be valid JSON." },
        400,
      );
    }

    const parsed = updateDualCustodyReleaseSchema.safeParse(body);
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
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? defaultService;
    const result = await service.update(parsed.data, {
      userId: auth.userId,
      teamId: auth.teamId,
    });

    return jsonResponse(
      {
        data: result.record,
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
  deps: DualCustodyHandlerDeps = {},
): Promise<Response> {
  try {
    const body = await parseJsonBody(request);
    if (body === null) {
      return jsonResponse(
        { error: "INVALID_JSON", message: "Request body must be valid JSON." },
        400,
      );
    }

    const parsed = deleteDualCustodyReleaseSchema.safeParse(body);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: "VALIDATION_ERROR",
          message: "Invalid delete payload.",
          issues: parsed.error.issues,
        },
        400,
      );
    }

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? defaultService;
    const result = await service.delete(parsed.data, {
      userId: auth.userId,
      teamId: auth.teamId,
    });

    return jsonResponse(
      {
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
