import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import { PrismaPlatformIntegrationRepository } from "@/lib/platform-integration/repository";
import {
  createPlatformBindingSchema,
  deletePlatformBindingQuerySchema,
  listPlatformBindingQuerySchema,
  patchPlatformBindingSchema,
} from "@/lib/platform-integration/schema";
import { PlatformIntegrationService } from "@/lib/platform-integration/service";
import { PlatformIntegrationError } from "@/lib/platform-integration/types";

let defaultService: PlatformIntegrationService | null = null;

function getDefaultService(): PlatformIntegrationService {
  if (!defaultService) {
    defaultService = new PlatformIntegrationService(
      new PrismaPlatformIntegrationRepository(),
    );
  }
  return defaultService;
}

function jsonNoStore(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function mapError(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonNoStore(
      { error: { code: error.code, message: error.message } },
      error.httpStatus,
    );
  }
  if (error instanceof PlatformIntegrationError) {
    return jsonNoStore(
      { error: { code: error.code, message: error.message } },
      error.statusCode,
    );
  }
  if (error instanceof EnvConfigError) {
    return jsonNoStore(
      { error: { code: error.code, message: error.message } },
      500,
    );
  }
  return jsonNoStore(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: error instanceof Error ? error.message : "Unexpected error",
      },
    },
    500,
  );
}

export interface PlatformIntegrationHandlerDeps {
  service?: PlatformIntegrationService;
  authDeps?: AuthDependencies;
}

export async function handleGetPlatformIntegration(
  request: Request,
  deps?: PlatformIntegrationHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = listPlatformBindingQuerySchema.safeParse({
      teamId: url.searchParams.get("teamId") ?? "",
      platformId: url.searchParams.get("platformId") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
    });
    if (!parsed.success) {
      return jsonNoStore(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid query parameters",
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
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? getDefaultService();
    const result = await service.listBindings(parsed.data);
    return jsonNoStore({ items: result.items, degraded: result.degraded }, 200);
  } catch (err) {
    return mapError(err);
  }
}

export async function handlePostPlatformIntegration(
  request: Request,
  deps?: PlatformIntegrationHandlerDeps,
): Promise<Response> {
  try {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonNoStore(
        { error: { code: "INVALID_JSON", message: "Invalid JSON body" } },
        400,
      );
    }

    const parsed = createPlatformBindingSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonNoStore(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid platform binding payload",
            details: parsed.error.flatten(),
          },
        },
        400,
      );
    }

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? getDefaultService();
    const result = await service.createBinding(parsed.data, auth.userId);
    return jsonNoStore(
      {
        item: result.record,
        idempotentReplay: result.idempotentReplay,
        event: result.event,
      },
      result.idempotentReplay ? 200 : 201,
    );
  } catch (err) {
    return mapError(err);
  }
}

export async function handlePatchPlatformIntegration(
  request: Request,
  deps?: PlatformIntegrationHandlerDeps,
): Promise<Response> {
  try {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonNoStore(
        { error: { code: "INVALID_JSON", message: "Invalid JSON body" } },
        400,
      );
    }

    const parsed = patchPlatformBindingSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonNoStore(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid patch payload",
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
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? getDefaultService();
    const result = await service.updateBinding(parsed.data);
    return jsonNoStore({ item: result.record, event: result.event }, 200);
  } catch (err) {
    return mapError(err);
  }
}

export async function handleDeletePlatformIntegration(
  request: Request,
  deps?: PlatformIntegrationHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = deletePlatformBindingQuerySchema.safeParse({
      teamId: url.searchParams.get("teamId") ?? "",
      id: url.searchParams.get("id") ?? "",
    });
    if (!parsed.success) {
      return jsonNoStore(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid delete parameters",
            details: parsed.error.flatten(),
          },
        },
        400,
      );
    }

    await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: ["ADMIN"],
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? getDefaultService();
    const result = await service.deleteBinding(
      parsed.data.teamId,
      parsed.data.id,
    );
    return jsonNoStore({ deleted: result.deleted, id: parsed.data.id }, 200);
  } catch (err) {
    return mapError(err);
  }
}
