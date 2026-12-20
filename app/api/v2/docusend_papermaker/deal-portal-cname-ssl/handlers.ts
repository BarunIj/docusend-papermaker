import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import { PrismaDealPortalCnameSslRepository } from "@/lib/deal-portal-cname-ssl/repository";
import {
  createDealPortalCnameSslSchema,
  deleteDealPortalCnameSslQuerySchema,
  listDealPortalCnameSslQuerySchema,
  patchDealPortalCnameSslSchema,
} from "@/lib/deal-portal-cname-ssl/schema";
import { DealPortalCnameSslService } from "@/lib/deal-portal-cname-ssl/service";
import { DealPortalCnameSslError } from "@/lib/deal-portal-cname-ssl/types";

let defaultService: DealPortalCnameSslService | null = null;

function getDefaultService(): DealPortalCnameSslService {
  if (!defaultService) {
    defaultService = new DealPortalCnameSslService(
      new PrismaDealPortalCnameSslRepository(),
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
  if (error instanceof DealPortalCnameSslError) {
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

export interface DealPortalCnameSslHandlerDeps {
  service?: DealPortalCnameSslService;
  authDeps?: AuthDependencies;
}

export async function handleGetDealPortalCnameSsl(
  request: Request,
  deps?: DealPortalCnameSslHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = listDealPortalCnameSslQuerySchema.safeParse({
      teamId: url.searchParams.get("teamId") ?? "",
      hostname: url.searchParams.get("hostname") ?? undefined,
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
    const result = await service.listPortals(parsed.data);
    return jsonNoStore({ items: result.items, degraded: result.degraded }, 200);
  } catch (err) {
    return mapError(err);
  }
}

export async function handlePostDealPortalCnameSsl(
  request: Request,
  deps?: DealPortalCnameSslHandlerDeps,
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

    const parsed = createDealPortalCnameSslSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonNoStore(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid deal portal CNAME SSL payload",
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
    const result = await service.createPortal(parsed.data, auth.userId);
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

export async function handlePatchDealPortalCnameSsl(
  request: Request,
  deps?: DealPortalCnameSslHandlerDeps,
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

    const parsed = patchDealPortalCnameSslSchema.safeParse(rawBody);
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
    const result = await service.updatePortal(parsed.data);
    return jsonNoStore({ item: result.record, event: result.event }, 200);
  } catch (err) {
    return mapError(err);
  }
}

export async function handleDeleteDealPortalCnameSsl(
  request: Request,
  deps?: DealPortalCnameSslHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = deleteDealPortalCnameSslQuerySchema.safeParse({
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
    const result = await service.deletePortal(
      parsed.data.teamId,
      parsed.data.id,
    );
    return jsonNoStore({ deleted: result.deleted, id: parsed.data.id }, 200);
  } catch (err) {
    return mapError(err);
  }
}
