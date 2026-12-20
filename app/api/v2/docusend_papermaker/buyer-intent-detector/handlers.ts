import {
  type AuthDependencies,
  AuthGuardError,
  requireTeamAuth,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  CreateBuyerIntentSchema,
  DeleteBuyerIntentSchema,
  ListBuyerIntentQuerySchema,
  UpdateBuyerIntentSchema,
} from "@/lib/buyer-intent-detector/schema";
import {
  buyerIntentDetectorService,
  type BuyerIntentDetectorService,
  BuyerIntentServiceError,
} from "@/lib/buyer-intent-detector/service";

export interface BuyerIntentHandlerOptions {
  authDeps?: Partial<AuthDependencies>;
  service?: BuyerIntentDetectorService;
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
      { error: { code: error.code, message: error.message } },
      error.httpStatus,
    );
  }
  if (error instanceof BuyerIntentServiceError) {
    const extra: Record<string, string> = {};
    if (error.retryAfterSec !== undefined) {
      extra["retry-after"] = String(error.retryAfterSec);
    }
    return jsonResponse(
      { error: { code: error.code, message: error.message } },
      error.httpStatus,
      extra,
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
        message: "An unexpected error occurred while processing the request.",
      },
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

export async function handleGetBuyerIntent(
  request: Request,
  options: BuyerIntentHandlerOptions = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = ListBuyerIntentQuerySchema.safeParse({
      teamId: url.searchParams.get("teamId") ?? "",
      viewerSessionId: url.searchParams.get("viewerSessionId") ?? undefined,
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
        },
        400,
      );
    }

    await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: options.authDeps,
    });

    const service = options.service ?? buyerIntentDetectorService;
    const signals = await service.listSignals(parsed.data);
    return jsonResponse({ data: signals, count: signals.length }, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePostBuyerIntent(
  request: Request,
  options: BuyerIntentHandlerOptions = {},
): Promise<Response> {
  try {
    const rawBody = await parseJsonBody(request);
    if (rawBody === null) {
      return jsonResponse(
        {
          error: {
            code: "INVALID_JSON",
            message: "Request body must be valid JSON.",
          },
        },
        400,
      );
    }

    const parsed = CreateBuyerIntentSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid buyer intent signal payload.",
            details: parsed.error.flatten(),
          },
        },
        400,
      );
    }

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: options.authDeps,
    });

    const service = options.service ?? buyerIntentDetectorService;
    const result = await service.createSignal(parsed.data, auth.userId);
    return jsonResponse(
      {
        data: result.signal,
        event: result.event,
        deduplicated: result.deduplicated,
        degraded: result.degraded,
      },
      result.deduplicated ? 200 : 201,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePatchBuyerIntent(
  request: Request,
  options: BuyerIntentHandlerOptions = {},
): Promise<Response> {
  try {
    const rawBody = await parseJsonBody(request);
    if (rawBody === null) {
      return jsonResponse(
        {
          error: {
            code: "INVALID_JSON",
            message: "Request body must be valid JSON.",
          },
        },
        400,
      );
    }

    const parsed = UpdateBuyerIntentSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid buyer intent update payload.",
            details: parsed.error.flatten(),
          },
        },
        400,
      );
    }

    await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: options.authDeps,
    });

    const service = options.service ?? buyerIntentDetectorService;
    const result = await service.updateSignalStatus(parsed.data);
    return jsonResponse(
      {
        data: result.signal,
        event: result.event,
        degraded: result.degraded,
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDeleteBuyerIntent(
  request: Request,
  options: BuyerIntentHandlerOptions = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    let candidate: Record<string, unknown> = {
      teamId: url.searchParams.get("teamId") ?? "",
      id: url.searchParams.get("id") ?? "",
    };

    if (!candidate.teamId || !candidate.id) {
      const rawBody = await parseJsonBody(request);
      if (rawBody && typeof rawBody === "object") {
        const body = rawBody as Record<string, unknown>;
        candidate = {
          teamId: candidate.teamId || body.teamId,
          id: candidate.id || body.id,
        };
      }
    }

    const parsed = DeleteBuyerIntentSchema.safeParse(candidate);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid delete parameters.",
            details: parsed.error.flatten(),
          },
        },
        400,
      );
    }

    await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: options.authDeps,
    });

    const service = options.service ?? buyerIntentDetectorService;
    const result = await service.deleteSignal(parsed.data);
    return jsonResponse({ data: result }, 200);
  } catch (error) {
    return handleError(error);
  }
}
