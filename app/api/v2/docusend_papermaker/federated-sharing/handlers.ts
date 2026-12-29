import {
  type AuthDependencies,
  AuthGuardError,
  requireTeamAuth,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  CreateFederationLinkSchema,
  DeleteFederationLinkSchema,
  FEATURE_ID,
  FederatedSharingError,
  FederatedSharingService,
  ListFederationLinksQuerySchema,
  UpdateFederationLinkSchema,
} from "@/lib/federated-sharing";

export interface FederatedSharingHandlerDeps {
  authDeps?: Partial<AuthDependencies>;
  service?: FederatedSharingService;
}

const DEFAULT_SERVICE = new FederatedSharingService();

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
      {
        error: {
          code: error.code,
          message: error.message,
        },
        featureId: FEATURE_ID,
      },
      error.httpStatus,
    );
  }

  if (error instanceof FederatedSharingError) {
    const headers: Record<string, string> = {};
    if (error.retryAfterSec !== undefined) {
      headers["retry-after"] = String(error.retryAfterSec);
    }
    return jsonResponse(
      {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
        },
        featureId: FEATURE_ID,
      },
      error.httpStatus,
      headers,
    );
  }

  if (error instanceof EnvConfigError) {
    return jsonResponse(
      {
        error: {
          code: error.code,
          message: error.message,
        },
        featureId: FEATURE_ID,
      },
      error.httpStatus,
    );
  }

  return jsonResponse(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred.",
      },
      featureId: FEATURE_ID,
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
          error: {
            code: "INVALID_JSON",
            message: "Request body must be valid JSON.",
          },
          featureId: FEATURE_ID,
        },
        400,
      ),
    };
  }
}

export async function handleGet(
  request: Request,
  deps: FederatedSharingHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = ListFederationLinksQuerySchema.safeParse({
      teamId: url.searchParams.get("teamId") ?? "",
      status: url.searchParams.get("status") ?? undefined,
      partnerOrgDomain: url.searchParams.get("partnerOrgDomain") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
    });

    if (!parsed.success) {
      return jsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid query parameters.",
            details: parsed.error.flatten(),
          },
          featureId: FEATURE_ID,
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

    const service = deps.service ?? DEFAULT_SERVICE;
    const links = await service.listLinks(parsed.data);
    const degraded = links.some((link) => link.status === "DEGRADED");

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        data: links,
        meta: {
          count: links.length,
          degraded,
        },
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePost(
  request: Request,
  deps: FederatedSharingHandlerDeps = {},
): Promise<Response> {
  try {
    const bodyResult = await parseJsonBody(request);
    if (!bodyResult.ok) return bodyResult.response;

    const parsed = CreateFederationLinkSchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid request payload.",
            details: parsed.error.flatten(),
          },
          featureId: FEATURE_ID,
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

    const service = deps.service ?? DEFAULT_SERVICE;
    const result = await service.createLink(parsed.data, auth.userId);

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        data: result.record,
        meta: {
          deduplicated: result.deduplicated,
          handshake: result.handshake,
        },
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
  deps: FederatedSharingHandlerDeps = {},
): Promise<Response> {
  try {
    const bodyResult = await parseJsonBody(request);
    if (!bodyResult.ok) return bodyResult.response;

    const parsed = UpdateFederationLinkSchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid update payload.",
            details: parsed.error.flatten(),
          },
          featureId: FEATURE_ID,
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

    const service = deps.service ?? DEFAULT_SERVICE;
    const result = await service.updateLink(parsed.data, auth.userId);

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        data: result.record,
        meta: {
          handshake: result.handshake ?? null,
        },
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
  deps: FederatedSharingHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    let rawPayload: unknown = {
      id: url.searchParams.get("id") ?? undefined,
      teamId: url.searchParams.get("teamId") ?? undefined,
    };

    if (!url.searchParams.get("id") || !url.searchParams.get("teamId")) {
      const bodyResult = await parseJsonBody(request);
      if (
        bodyResult.ok &&
        bodyResult.data &&
        typeof bodyResult.data === "object"
      ) {
        rawPayload = {
          ...(bodyResult.data as Record<string, unknown>),
          ...(url.searchParams.get("id")
            ? { id: url.searchParams.get("id") }
            : {}),
          ...(url.searchParams.get("teamId")
            ? { teamId: url.searchParams.get("teamId") }
            : {}),
        };
      }
    }

    const parsed = DeleteFederationLinkSchema.safeParse(rawPayload);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Valid id and teamId are required.",
            details: parsed.error.flatten(),
          },
          featureId: FEATURE_ID,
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

    const service = deps.service ?? DEFAULT_SERVICE;
    const result = await service.deleteLink(
      parsed.data.teamId,
      parsed.data.id,
      auth.userId,
    );

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        data: { deleted: result.deleted, id: result.id },
        event: result.event,
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}
