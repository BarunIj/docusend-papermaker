import {
  type AuthDependencies,
  AuthGuardError,
  requireTeamAuth,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  CleanroomBrowserStreamService,
  CleanroomStreamServiceError,
} from "@/lib/cleanroom-browser-stream/service";
import {
  createCleanroomStreamSchema,
  deleteCleanroomStreamSchema,
  listCleanroomStreamsQuerySchema,
  updateCleanroomStreamSchema,
} from "@/lib/cleanroom-browser-stream/schema";
import { CLEANROOM_BROWSER_STREAM_FEATURE_ID } from "@/lib/cleanroom-browser-stream/types";

export interface CleanroomStreamHandlerDeps {
  service?: CleanroomBrowserStreamService;
  authDeps?: Partial<AuthDependencies>;
}

const DEFAULT_SERVICE = new CleanroomBrowserStreamService();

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
      pragma: "no-cache",
      ...extraHeaders,
    },
  });
}

function handleError(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      {
        error: error.message,
        code: error.code,
        featureId: CLEANROOM_BROWSER_STREAM_FEATURE_ID,
      },
      error.httpStatus,
    );
  }
  if (error instanceof CleanroomStreamServiceError) {
    const extraHeaders =
      error.retryAfterSec !== undefined
        ? { "retry-after": String(error.retryAfterSec) }
        : undefined;
    return jsonResponse(
      {
        error: error.message,
        code: error.code,
        featureId: CLEANROOM_BROWSER_STREAM_FEATURE_ID,
      },
      error.httpStatus,
      extraHeaders,
    );
  }
  if (error instanceof EnvConfigError) {
    return jsonResponse(
      {
        error: error.message,
        code: error.code,
        featureId: CLEANROOM_BROWSER_STREAM_FEATURE_ID,
      },
      error.httpStatus,
    );
  }
  return jsonResponse(
    {
      error: "Internal server error",
      code: "INTERNAL_ERROR",
      featureId: CLEANROOM_BROWSER_STREAM_FEATURE_ID,
    },
    500,
  );
}

async function parseJsonBody(
  request: Request,
): Promise<{ ok: true; data: unknown } | { ok: false; response: Response }> {
  try {
    const data = await request.json();
    return { ok: true, data };
  } catch {
    return {
      ok: false,
      response: jsonResponse(
        {
          error: "Invalid JSON request body.",
          code: "INVALID_JSON",
          featureId: CLEANROOM_BROWSER_STREAM_FEATURE_ID,
        },
        400,
      ),
    };
  }
}

export async function handleGetCleanroomStreams(
  request: Request,
  deps: CleanroomStreamHandlerDeps = {},
): Promise<Response> {
  const url = new URL(request.url);
  const parsed = listCleanroomStreamsQuerySchema.safeParse({
    teamId: url.searchParams.get("teamId") ?? "",
    dataroomId: url.searchParams.get("dataroomId") ?? undefined,
  });

  if (!parsed.success) {
    return jsonResponse(
      {
        error: "Invalid query parameters.",
        code: "VALIDATION_ERROR",
        issues: parsed.error.issues,
        featureId: CLEANROOM_BROWSER_STREAM_FEATURE_ID,
      },
      400,
    );
  }

  try {
    await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps,
    });
    const service = deps.service ?? DEFAULT_SERVICE;
    const streams = await service.listStreams(
      parsed.data.teamId,
      parsed.data.dataroomId,
    );
    return jsonResponse(
      {
        featureId: CLEANROOM_BROWSER_STREAM_FEATURE_ID,
        teamId: parsed.data.teamId,
        streams,
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handleCreateCleanroomStream(
  request: Request,
  deps: CleanroomStreamHandlerDeps = {},
): Promise<Response> {
  const body = await parseJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = createCleanroomStreamSchema.safeParse(body.data);
  if (!parsed.success) {
    return jsonResponse(
      {
        error: "Invalid stream creation payload.",
        code: "VALIDATION_ERROR",
        issues: parsed.error.issues,
        featureId: CLEANROOM_BROWSER_STREAM_FEATURE_ID,
      },
      400,
    );
  }

  try {
    const auth = await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps,
    });
    const service = deps.service ?? DEFAULT_SERVICE;
    const result = await service.createStream(parsed.data, auth.userId);
    return jsonResponse(
      {
        featureId: CLEANROOM_BROWSER_STREAM_FEATURE_ID,
        stream: result.record,
        event: result.event,
        idempotentReplay: Boolean(result.idempotentReplay),
      },
      result.idempotentReplay ? 200 : 201,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handleUpdateCleanroomStream(
  request: Request,
  deps: CleanroomStreamHandlerDeps = {},
): Promise<Response> {
  const body = await parseJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = updateCleanroomStreamSchema.safeParse(body.data);
  if (!parsed.success) {
    return jsonResponse(
      {
        error: "Invalid stream update payload.",
        code: "VALIDATION_ERROR",
        issues: parsed.error.issues,
        featureId: CLEANROOM_BROWSER_STREAM_FEATURE_ID,
      },
      400,
    );
  }

  try {
    const auth = await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });
    const service = deps.service ?? DEFAULT_SERVICE;
    const result = await service.updateStream(parsed.data, auth.userId);
    return jsonResponse(
      {
        featureId: CLEANROOM_BROWSER_STREAM_FEATURE_ID,
        stream: result.record,
        event: result.event,
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDeleteCleanroomStream(
  request: Request,
  deps: CleanroomStreamHandlerDeps = {},
): Promise<Response> {
  const url = new URL(request.url);
  const queryTeamId = url.searchParams.get("teamId");
  const queryId = url.searchParams.get("id");

  let candidate: unknown;
  if (queryTeamId && queryId) {
    candidate = { teamId: queryTeamId, id: queryId };
  } else {
    const body = await parseJsonBody(request);
    if (!body.ok) return body.response;
    candidate = body.data;
  }

  const parsed = deleteCleanroomStreamSchema.safeParse(candidate);
  if (!parsed.success) {
    return jsonResponse(
      {
        error: "Invalid stream delete payload.",
        code: "VALIDATION_ERROR",
        issues: parsed.error.issues,
        featureId: CLEANROOM_BROWSER_STREAM_FEATURE_ID,
      },
      400,
    );
  }

  try {
    const auth = await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });
    const service = deps.service ?? DEFAULT_SERVICE;
    const result = await service.deleteStream(parsed.data, auth.userId);
    return jsonResponse(
      {
        featureId: CLEANROOM_BROWSER_STREAM_FEATURE_ID,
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
