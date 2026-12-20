import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
  type TeamMemberRole,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  CreateI18nBundleSchema,
  DeleteI18nBundleSchema,
  ListI18nBundlesQuerySchema,
  UpdateI18nBundleSchema,
} from "@/lib/i18n-compliance/schema";
import {
  I18nComplianceService,
  defaultI18nComplianceService,
} from "@/lib/i18n-compliance/service";
import { I18nComplianceError } from "@/lib/i18n-compliance/types";

export interface I18nComplianceHandlerDeps {
  service?: I18nComplianceService;
  authDeps?: Partial<AuthDependencies>;
}

const DEFAULT_WRITE_ROLES: TeamMemberRole[] = ["ADMIN", "MANAGER"];
const DEFAULT_READ_ROLES: TeamMemberRole[] = ["ADMIN", "MANAGER", "MEMBER"];

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}

function handleError(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      { error: error.message, code: error.code },
      error.httpStatus,
    );
  }
  if (error instanceof I18nComplianceError) {
    const headers: Record<string, string> = {};
    if (error.retryAfterSec !== undefined) {
      headers["retry-after"] = String(error.retryAfterSec);
    }
    return jsonResponse(
      { error: error.message, code: error.code },
      error.httpStatus,
      headers,
    );
  }
  if (error instanceof EnvConfigError) {
    return jsonResponse(
      { error: error.message, code: error.code },
      error.httpStatus,
    );
  }
  const message =
    error instanceof Error ? error.message : "Internal server error.";
  return jsonResponse({ error: message, code: "INTERNAL_ERROR" }, 500);
}

async function parseJsonBody(
  request: Request,
): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await request.json();
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

export async function handleGet(
  request: Request,
  deps: I18nComplianceHandlerDeps = {},
): Promise<Response> {
  const service = deps.service ?? defaultI18nComplianceService;
  try {
    const url = new URL(request.url);
    const idParam = url.searchParams.get("id")?.trim();
    const rawQuery = {
      teamId: url.searchParams.get("teamId") ?? "",
      locale: url.searchParams.get("locale") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
      regionCode: url.searchParams.get("regionCode") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
    };

    const parsed = ListI18nBundlesQuerySchema.safeParse(rawQuery);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: "Invalid query parameters.",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        400,
      );
    }

    await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: DEFAULT_READ_ROLES,
      deps: deps.authDeps,
    });

    if (idParam) {
      const bundle = await service.getBundleById(idParam, parsed.data.teamId);
      return jsonResponse(
        { bundle, degraded: bundle.status === "DEGRADED" },
        200,
      );
    }

    const bundles = await service.listBundles({
      teamId: parsed.data.teamId,
      locale: parsed.data.locale,
      status: parsed.data.status,
      regionCode: parsed.data.regionCode,
      limit: parsed.data.limit,
    });

    const degraded = bundles.some(
      (b) => b.status === "DEGRADED" || !b.slaCompliant,
    );
    return jsonResponse({ bundles, count: bundles.length, degraded }, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePost(
  request: Request,
  deps: I18nComplianceHandlerDeps = {},
): Promise<Response> {
  const service = deps.service ?? defaultI18nComplianceService;
  try {
    const rawBody = await parseJsonBody(request);
    if (!rawBody) {
      return jsonResponse(
        { error: "Request body must be valid JSON.", code: "INVALID_JSON" },
        400,
      );
    }

    const headerIdempotencyKey = request.headers.get("idempotency-key")?.trim();
    const candidate = {
      ...rawBody,
      idempotencyKey:
        typeof rawBody.idempotencyKey === "string" &&
        rawBody.idempotencyKey.trim()
          ? rawBody.idempotencyKey
          : (headerIdempotencyKey ?? ""),
    };

    const parsed = CreateI18nBundleSchema.safeParse(candidate);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: "Invalid request payload.",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        400,
      );
    }

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: DEFAULT_WRITE_ROLES,
      deps: deps.authDeps,
    });

    const result = await service.createBundle({
      teamId: auth.teamId,
      idempotencyKey: parsed.data.idempotencyKey,
      locale: parsed.data.locale,
      direction: parsed.data.direction,
      regionCode: parsed.data.regionCode,
      gzipSizeBytes: parsed.data.gzipSizeBytes,
      status: parsed.data.status,
      payloadJson: parsed.data.payloadJson,
      createdByUserId: auth.userId,
    });

    return jsonResponse(
      {
        bundle: result.bundle,
        event: result.event,
        idempotentReplay: result.idempotentReplay,
        degraded: result.degraded,
        ...(result.slaWarning ? { slaWarning: result.slaWarning } : {}),
      },
      result.idempotentReplay ? 200 : 201,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePatch(
  request: Request,
  deps: I18nComplianceHandlerDeps = {},
): Promise<Response> {
  const service = deps.service ?? defaultI18nComplianceService;
  try {
    const rawBody = await parseJsonBody(request);
    if (!rawBody) {
      return jsonResponse(
        { error: "Request body must be valid JSON.", code: "INVALID_JSON" },
        400,
      );
    }

    const parsed = UpdateI18nBundleSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: "Invalid update payload.",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        400,
      );
    }

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: DEFAULT_WRITE_ROLES,
      deps: deps.authDeps,
    });

    const result = await service.updateBundle({
      id: parsed.data.id,
      teamId: auth.teamId,
      expectedVersion: parsed.data.expectedVersion,
      status: parsed.data.status,
      direction: parsed.data.direction,
      regionCode: parsed.data.regionCode,
      gzipSizeBytes: parsed.data.gzipSizeBytes,
      payloadJson: parsed.data.payloadJson,
    });

    return jsonResponse(
      {
        bundle: result.bundle,
        event: result.event,
        degraded: result.degraded,
        ...(result.slaWarning ? { slaWarning: result.slaWarning } : {}),
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDelete(
  request: Request,
  deps: I18nComplianceHandlerDeps = {},
): Promise<Response> {
  const service = deps.service ?? defaultI18nComplianceService;
  try {
    const url = new URL(request.url);
    const body = await parseJsonBody(request);
    const versionParam = url.searchParams.get("expectedVersion");
    const candidate = {
      teamId:
        (body?.teamId as string | undefined) ??
        url.searchParams.get("teamId") ??
        "",
      id: (body?.id as string | undefined) ?? url.searchParams.get("id") ?? "",
      expectedVersion:
        body?.expectedVersion !== undefined
          ? body.expectedVersion
          : versionParam !== null
            ? Number(versionParam)
            : undefined,
    };

    const parsed = DeleteI18nBundleSchema.safeParse(candidate);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: "Invalid delete parameters.",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        400,
      );
    }

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: DEFAULT_WRITE_ROLES,
      deps: deps.authDeps,
    });

    const result = await service.deleteBundle({
      id: parsed.data.id,
      teamId: auth.teamId,
      expectedVersion: parsed.data.expectedVersion,
    });

    return jsonResponse(
      {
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
