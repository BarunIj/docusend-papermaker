import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import { PrismaCanaryHoneypotTrapRepository } from "@/lib/canary-honeypot-trap/repository";
import {
  createCanaryHoneypotTrapSchema,
  deleteCanaryHoneypotTrapQuerySchema,
  listCanaryHoneypotTrapQuerySchema,
  patchCanaryHoneypotTrapSchema,
} from "@/lib/canary-honeypot-trap/schema";
import { CanaryHoneypotTrapService } from "@/lib/canary-honeypot-trap/service";
import { CanaryHoneypotTrapError } from "@/lib/canary-honeypot-trap/types";

let defaultService: CanaryHoneypotTrapService | null = null;

function getDefaultService(): CanaryHoneypotTrapService {
  if (!defaultService) {
    defaultService = new CanaryHoneypotTrapService(
      new PrismaCanaryHoneypotTrapRepository(),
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
  if (error instanceof CanaryHoneypotTrapError) {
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

export interface CanaryHoneypotHandlerDeps {
  service?: CanaryHoneypotTrapService;
  authDeps?: AuthDependencies;
}

export async function handleGetCanaryHoneypotTrap(
  request: Request,
  deps?: CanaryHoneypotHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = listCanaryHoneypotTrapQuerySchema.safeParse({
      teamId: url.searchParams.get("teamId") ?? "",
      documentId: url.searchParams.get("documentId") ?? undefined,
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
    const result = await service.listTraps(parsed.data);
    return jsonNoStore({ items: result.items, degraded: result.degraded }, 200);
  } catch (err) {
    return mapError(err);
  }
}

export async function handlePostCanaryHoneypotTrap(
  request: Request,
  deps?: CanaryHoneypotHandlerDeps,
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

    const parsed = createCanaryHoneypotTrapSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonNoStore(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid canary honeypot trap payload",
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
    const result = await service.createTrap(parsed.data, auth.userId);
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

export async function handlePatchCanaryHoneypotTrap(
  request: Request,
  deps?: CanaryHoneypotHandlerDeps,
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

    const parsed = patchCanaryHoneypotTrapSchema.safeParse(rawBody);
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
    const result = await service.updateTrap(parsed.data);
    return jsonNoStore({ item: result.record, event: result.event }, 200);
  } catch (err) {
    return mapError(err);
  }
}

export async function handleDeleteCanaryHoneypotTrap(
  request: Request,
  deps?: CanaryHoneypotHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = deleteCanaryHoneypotTrapQuerySchema.safeParse({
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
    const result = await service.deleteTrap(parsed.data.teamId, parsed.data.id);
    return jsonNoStore({ deleted: result.deleted, id: parsed.data.id }, 200);
  } catch (err) {
    return mapError(err);
  }
}
