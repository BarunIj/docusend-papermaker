import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import { PrismaGhostBuyerAlertRepository } from "@/lib/ghost-buyer-alert/repository";
import {
  createGhostBuyerAlertSchema,
  deleteGhostBuyerAlertQuerySchema,
  listGhostBuyerAlertQuerySchema,
  patchGhostBuyerAlertSchema,
} from "@/lib/ghost-buyer-alert/schema";
import { GhostBuyerAlertService } from "@/lib/ghost-buyer-alert/service";
import { GhostBuyerAlertError } from "@/lib/ghost-buyer-alert/types";

let defaultService: GhostBuyerAlertService | null = null;

function getDefaultService(): GhostBuyerAlertService {
  if (!defaultService) {
    defaultService = new GhostBuyerAlertService(
      new PrismaGhostBuyerAlertRepository(),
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
  if (error instanceof GhostBuyerAlertError) {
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

export interface GhostBuyerAlertHandlerDeps {
  service?: GhostBuyerAlertService;
  authDeps?: AuthDependencies;
}

export async function handleGetGhostBuyerAlert(
  request: Request,
  deps?: GhostBuyerAlertHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = listGhostBuyerAlertQuerySchema.safeParse({
      teamId: url.searchParams.get("teamId") ?? "",
      dataroomId: url.searchParams.get("dataroomId") ?? undefined,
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
    const result = await service.listAlerts(parsed.data);
    return jsonNoStore({ items: result.items, degraded: result.degraded }, 200);
  } catch (err) {
    return mapError(err);
  }
}

export async function handlePostGhostBuyerAlert(
  request: Request,
  deps?: GhostBuyerAlertHandlerDeps,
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

    const parsed = createGhostBuyerAlertSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonNoStore(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid ghost-buyer alert payload",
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
    const result = await service.createAlert(parsed.data, auth.userId);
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

export async function handlePatchGhostBuyerAlert(
  request: Request,
  deps?: GhostBuyerAlertHandlerDeps,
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

    const parsed = patchGhostBuyerAlertSchema.safeParse(rawBody);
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
    const result = await service.updateAlert(parsed.data);
    return jsonNoStore({ item: result.record, event: result.event }, 200);
  } catch (err) {
    return mapError(err);
  }
}

export async function handleDeleteGhostBuyerAlert(
  request: Request,
  deps?: GhostBuyerAlertHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = deleteGhostBuyerAlertQuerySchema.safeParse({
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
    const result = await service.deleteAlert(
      parsed.data.teamId,
      parsed.data.id,
    );
    return jsonNoStore({ deleted: result.deleted, id: parsed.data.id }, 200);
  } catch (err) {
    return mapError(err);
  }
}
