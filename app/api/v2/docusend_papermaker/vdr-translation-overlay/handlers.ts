import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  createOverlayBodySchema,
  deleteOverlayQuerySchema,
  FEATURE_ID,
  listOverlayQuerySchema,
  serializeOverlayRecord,
  UNOFFICIAL_TRANSLATION_BANNER_TEXT,
  updateOverlayBodySchema,
  VdrOverlayServiceError,
  VdrTranslationOverlayService,
} from "@/lib/vdr-translation-overlay";

export interface OverlayHandlerDeps {
  authDeps?: Partial<AuthDependencies>;
  service?: VdrTranslationOverlayService;
}

const DEFAULT_HEADERS: Record<string, string> = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
};

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...DEFAULT_HEADERS,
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

  if (error instanceof VdrOverlayServiceError) {
    const extraHeaders =
      error.retryAfterSec !== undefined
        ? { "retry-after": String(error.retryAfterSec) }
        : undefined;
    return jsonResponse(
      {
        error: {
          code: error.code,
          message: error.message,
        },
        featureId: FEATURE_ID,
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

const defaultService = new VdrTranslationOverlayService();

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new VdrOverlayServiceError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
}

export async function handleGetOverlays(
  request: Request,
  deps: OverlayHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = listOverlayQuerySchema.safeParse({
      teamId: url.searchParams.get("teamId") ?? "",
      documentId: url.searchParams.get("documentId") ?? undefined,
      targetLocale: url.searchParams.get("targetLocale") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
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

    const service = deps.service ?? defaultService;
    const result = await service.listOverlays(parsed.data);

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        unofficialBanner: true,
        unofficialBannerText: UNOFFICIAL_TRANSLATION_BANNER_TEXT,
        degraded: result.degraded,
        ...(result.reason ? { reason: result.reason } : {}),
        items: result.items.map(serializeOverlayRecord),
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handleCreateOverlay(
  request: Request,
  deps: OverlayHandlerDeps = {},
): Promise<Response> {
  try {
    const rawBody = await parseJsonBody(request);
    const parsed = createOverlayBodySchema.safeParse(rawBody);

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

    const service = deps.service ?? defaultService;
    const result = await service.createOverlay({
      teamId: auth.teamId,
      idempotencyKey: parsed.data.idempotencyKey,
      documentId: parsed.data.documentId,
      targetLocale: parsed.data.targetLocale,
      sourceText: parsed.data.sourceText,
      glossaryLock: parsed.data.glossaryLock,
      unofficialBanner: true,
      notes: parsed.data.notes,
      metadata: parsed.data.metadata,
      createdByUserId: auth.userId,
    });

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        idempotentReplay: result.idempotentReplay,
        unofficialBanner: true,
        unofficialBannerText: UNOFFICIAL_TRANSLATION_BANNER_TEXT,
        item: serializeOverlayRecord(result.record),
        event: result.event,
      },
      result.idempotentReplay ? 200 : 201,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handleUpdateOverlay(
  request: Request,
  deps: OverlayHandlerDeps = {},
): Promise<Response> {
  try {
    const rawBody = await parseJsonBody(request);
    const parsed = updateOverlayBodySchema.safeParse(rawBody);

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

    const service = deps.service ?? defaultService;
    const result = await service.updateOverlayStatus({
      id: parsed.data.id,
      teamId: auth.teamId,
      expectedVersion: parsed.data.expectedVersion,
      status: parsed.data.status,
      glossaryLock: parsed.data.glossaryLock,
      sourceText: parsed.data.sourceText,
      unofficialBanner: true,
      notes: parsed.data.notes,
      updatedByUserId: auth.userId,
    });

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        unofficialBanner: true,
        unofficialBannerText: UNOFFICIAL_TRANSLATION_BANNER_TEXT,
        item: serializeOverlayRecord(result.record),
        event: result.event,
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDeleteOverlay(
  request: Request,
  deps: OverlayHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = deleteOverlayQuerySchema.safeParse({
      teamId: url.searchParams.get("teamId") ?? "",
      id: url.searchParams.get("id") ?? "",
    });

    if (!parsed.success) {
      return jsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid delete query parameters.",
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

    const service = deps.service ?? defaultService;
    const result = await service.deleteOverlay(
      auth.teamId,
      parsed.data.id,
      auth.userId,
    );

    return jsonResponse(
      {
        featureId: FEATURE_ID,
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
