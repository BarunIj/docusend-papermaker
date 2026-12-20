import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import { PrismaRemoteUnshareFenceRepository } from "@/lib/remote-unshare-fence/repository";
import {
  createRemoteUnshareFenceSchema,
  deleteRemoteUnshareFenceQuerySchema,
  listRemoteUnshareFenceQuerySchema,
  patchRemoteUnshareFenceSchema,
} from "@/lib/remote-unshare-fence/schema";
import { RemoteUnshareFenceService } from "@/lib/remote-unshare-fence/service";
import { RemoteUnshareFenceError } from "@/lib/remote-unshare-fence/types";

let defaultService: RemoteUnshareFenceService | null = null;

function getDefaultService(): RemoteUnshareFenceService {
  if (!defaultService) {
    defaultService = new RemoteUnshareFenceService(
      new PrismaRemoteUnshareFenceRepository(),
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
  if (error instanceof RemoteUnshareFenceError) {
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

export interface RemoteUnshareHandlerDeps {
  service?: RemoteUnshareFenceService;
  authDeps?: AuthDependencies;
}

export async function handleGetRemoteUnshareFence(
  request: Request,
  deps?: RemoteUnshareHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = listRemoteUnshareFenceQuerySchema.safeParse({
      teamId: url.searchParams.get("teamId") ?? "",
      linkId: url.searchParams.get("linkId") ?? undefined,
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
    const result = await service.listFences(parsed.data);
    return jsonNoStore({ items: result.items, degraded: result.degraded }, 200);
  } catch (err) {
    return mapError(err);
  }
}

export async function handlePostRemoteUnshareFence(
  request: Request,
  deps?: RemoteUnshareHandlerDeps,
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

    const parsed = createRemoteUnshareFenceSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonNoStore(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid remote unshare fence payload",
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
    const result = await service.createFence(parsed.data, auth.userId);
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

export async function handlePatchRemoteUnshareFence(
  request: Request,
  deps?: RemoteUnshareHandlerDeps,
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

    const parsed = patchRemoteUnshareFenceSchema.safeParse(rawBody);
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
    const result = await service.updateFence(parsed.data);
    return jsonNoStore({ item: result.record, event: result.event }, 200);
  } catch (err) {
    return mapError(err);
  }
}

export async function handleDeleteRemoteUnshareFence(
  request: Request,
  deps?: RemoteUnshareHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = deleteRemoteUnshareFenceQuerySchema.safeParse({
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
    const result = await service.deleteFence(
      parsed.data.teamId,
      parsed.data.id,
    );
    return jsonNoStore({ deleted: result.deleted, id: parsed.data.id }, 200);
  } catch (err) {
    return mapError(err);
  }
}
