import {
  AuthDependencies,
  AuthGuardError,
  requireAuthenticatedTeamMember,
} from "@/lib/api/v2/docusend-auth";
import {
  PaywallRepository,
  PrismaPaywallRepository,
} from "@/lib/paywall/paywall-repository";
import {
  PaywallService,
  PaywallServiceError,
} from "@/lib/paywall/paywall-service";

export interface LinkRouteContext {
  params: Promise<{ linkId: string }> | { linkId: string };
}

export interface PaywallHandlerDeps {
  repository?: PaywallRepository;
  service?: PaywallService;
  authDeps?: AuthDependencies;
}

async function resolveService(deps?: PaywallHandlerDeps): Promise<{
  service: PaywallService;
  repository: PaywallRepository;
}> {
  if (deps?.service && deps?.repository) {
    return { service: deps.service, repository: deps.repository };
  }
  const repository =
    deps?.repository ??
    new PrismaPaywallRepository((await import("@/lib/prisma")).default);
  const service = deps?.service ?? new PaywallService({ repository });
  return { service, repository };
}

function jsonResponse(
  status: number,
  body: Record<string, unknown>,
  extraHeaders?: Record<string, string>,
): Response {
  const headers: Record<string, string> = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...(extraHeaders ?? {}),
  };
  return new Response(JSON.stringify(body), { status, headers });
}

export function mapPaywallError(err: unknown): Response {
  if (err instanceof AuthGuardError) {
    return jsonResponse(err.httpStatus, {
      error: { code: err.code, message: err.message },
    });
  }
  if (err instanceof PaywallServiceError) {
    return jsonResponse(err.httpStatus, {
      error: { code: err.code, message: err.message },
    });
  }
  const message =
    err instanceof Error ? err.message : "Unexpected internal server error";
  return jsonResponse(500, {
    error: { code: "INTERNAL_SERVER_ERROR", message },
  });
}

async function resolveLinkId(ctx: LinkRouteContext): Promise<string> {
  const resolved = await ctx.params;
  const linkId = (resolved?.linkId || "").trim();
  if (!linkId) {
    throw new PaywallServiceError(
      400,
      "MISSING_LINK_ID",
      "A nonblank link ID is required.",
    );
  }
  return linkId;
}

export async function handleGetLinkPaywall(
  request: Request,
  ctx: LinkRouteContext,
  deps?: PaywallHandlerDeps,
): Promise<Response> {
  try {
    const linkId = await resolveLinkId(ctx);
    const { service, repository } = await resolveService(deps);
    const link = await repository.findLinkById(linkId);
    if (!link || link.deletedAt || !link.teamId) {
      return jsonResponse(404, {
        error: { code: "LINK_NOT_FOUND", message: "Link not found" },
      });
    }
    const auth = await requireAuthenticatedTeamMember(
      request,
      link.teamId,
      ["ADMIN", "MANAGER", "MEMBER"],
      deps?.authDeps,
    );
    const data = await service.getOwnerLinkPaywall(auth.teamId, linkId);
    return jsonResponse(200, { data });
  } catch (err) {
    return mapPaywallError(err);
  }
}

export async function handleUpsertLinkPaywall(
  request: Request,
  ctx: LinkRouteContext,
  deps?: PaywallHandlerDeps,
): Promise<Response> {
  try {
    const linkId = await resolveLinkId(ctx);
    const { service, repository } = await resolveService(deps);
    const link = await repository.findLinkById(linkId);
    if (!link || link.deletedAt || !link.teamId) {
      return jsonResponse(404, {
        error: { code: "LINK_NOT_FOUND", message: "Link not found" },
      });
    }
    const auth = await requireAuthenticatedTeamMember(
      request,
      link.teamId,
      ["ADMIN", "MANAGER"],
      deps?.authDeps,
    );
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonResponse(400, {
        error: {
          code: "INVALID_JSON",
          message: "Request body must be valid JSON",
        },
      });
    }
    const config = await service.upsertOwnerLinkPaywall(
      auth.teamId,
      linkId,
      body,
    );
    return jsonResponse(200, { data: config });
  } catch (err) {
    return mapPaywallError(err);
  }
}

export async function handleDisableLinkPaywall(
  request: Request,
  ctx: LinkRouteContext,
  deps?: PaywallHandlerDeps,
): Promise<Response> {
  try {
    const linkId = await resolveLinkId(ctx);
    const { service, repository } = await resolveService(deps);
    const link = await repository.findLinkById(linkId);
    if (!link || link.deletedAt || !link.teamId) {
      return jsonResponse(404, {
        error: { code: "LINK_NOT_FOUND", message: "Link not found" },
      });
    }
    const auth = await requireAuthenticatedTeamMember(
      request,
      link.teamId,
      ["ADMIN", "MANAGER"],
      deps?.authDeps,
    );
    const config = await service.disableOwnerLinkPaywall(auth.teamId, linkId);
    return jsonResponse(200, { data: config });
  } catch (err) {
    return mapPaywallError(err);
  }
}
