import { ZodError } from "zod";

import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  PrismaVdrSemanticSearchRepository,
  VDR_SEMANTIC_SEARCH_FEATURE_ID,
  VdrSemanticSearchError,
  VdrSemanticSearchService,
  createVdrSemanticSearchSchema,
  deleteVdrSemanticSearchSchema,
  listVdrSemanticSearchSchema,
  updateVdrSemanticSearchStatusSchema,
} from "@/lib/vdr-semantic-search";

export interface VdrSemanticSearchHandlerDeps {
  service?: VdrSemanticSearchService;
  authDeps?: Partial<AuthDependencies>;
}

const defaultService = new VdrSemanticSearchService({
  repository: new PrismaVdrSemanticSearchRepository(),
});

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

function handleError(err: unknown): Response {
  if (err instanceof AuthGuardError) {
    return jsonResponse(
      { ok: false, error: err.code, message: err.message },
      err.httpStatus,
    );
  }
  if (err instanceof VdrSemanticSearchError) {
    const extraHeaders =
      err.retryAfterSec !== undefined
        ? { "retry-after": String(err.retryAfterSec) }
        : undefined;
    return jsonResponse(
      { ok: false, error: err.code, message: err.message },
      err.httpStatus,
      extraHeaders,
    );
  }
  if (err instanceof ZodError) {
    return jsonResponse(
      {
        ok: false,
        error: "VALIDATION_ERROR",
        message: "Request validation failed.",
        issues: err.issues,
      },
      400,
    );
  }
  if (err instanceof EnvConfigError) {
    return jsonResponse(
      { ok: false, error: err.code, message: err.message },
      err.httpStatus,
    );
  }
  return jsonResponse(
    {
      ok: false,
      error: "INTERNAL_ERROR",
      message: "An unexpected error occurred.",
    },
    500,
  );
}

async function readJsonBody(
  request: Request,
): Promise<Record<string, unknown>> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new VdrSemanticSearchError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new VdrSemanticSearchError(
      400,
      "INVALID_BODY",
      "Request body must be a JSON object.",
    );
  }
  return raw as Record<string, unknown>;
}

export async function handleGet(
  request: Request,
  deps?: VdrSemanticSearchHandlerDeps,
): Promise<Response> {
  try {
    const service = deps?.service ?? defaultService;
    const url = new URL(request.url);
    const teamId = url.searchParams.get("teamId") ?? "";

    await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps?.authDeps,
    });

    const id = url.searchParams.get("id");
    if (id && id.trim()) {
      const record = await service.getById(teamId.trim(), id.trim());
      return jsonResponse(
        {
          ok: true,
          featureId: VDR_SEMANTIC_SEARCH_FEATURE_ID,
          data: record,
        },
        200,
      );
    }

    const parsed = listVdrSemanticSearchSchema.parse({
      teamId,
      dataroomId: url.searchParams.get("dataroomId") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
    });

    const records = await service.list(parsed);
    return jsonResponse(
      {
        ok: true,
        featureId: VDR_SEMANTIC_SEARCH_FEATURE_ID,
        data: records,
        count: records.length,
        degraded: records.some((r) => r.status === "DEGRADED"),
      },
      200,
    );
  } catch (err) {
    return handleError(err);
  }
}

export async function handlePost(
  request: Request,
  deps?: VdrSemanticSearchHandlerDeps,
): Promise<Response> {
  try {
    const service = deps?.service ?? defaultService;
    const body = await readJsonBody(request);
    const parsed = createVdrSemanticSearchSchema.parse(body);

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps?.authDeps,
    });

    const result = await service.createIndex({
      ...parsed,
      teamId: auth.teamId,
      createdByUserId: auth.userId,
    });

    return jsonResponse(
      {
        ok: true,
        featureId: VDR_SEMANTIC_SEARCH_FEATURE_ID,
        data: result.record,
        event: result.event,
        deduplicated: result.deduplicated,
        slaCompliant: result.slaCompliant,
        degraded: result.degraded,
        pdfJsDeepLink: result.pdfJsDeepLink,
      },
      result.deduplicated ? 200 : 201,
    );
  } catch (err) {
    return handleError(err);
  }
}

export async function handlePatch(
  request: Request,
  deps?: VdrSemanticSearchHandlerDeps,
): Promise<Response> {
  try {
    const service = deps?.service ?? defaultService;
    const body = await readJsonBody(request);
    const parsed = updateVdrSemanticSearchStatusSchema.parse(body);

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps?.authDeps,
    });

    const result = await service.updateStatus({
      ...parsed,
      teamId: auth.teamId,
    });

    return jsonResponse(
      {
        ok: true,
        featureId: VDR_SEMANTIC_SEARCH_FEATURE_ID,
        data: result.record,
        event: result.event,
        slaCompliant: result.slaCompliant,
        degraded: result.degraded,
        pdfJsDeepLink: result.pdfJsDeepLink,
      },
      200,
    );
  } catch (err) {
    return handleError(err);
  }
}

export async function handleDelete(
  request: Request,
  deps?: VdrSemanticSearchHandlerDeps,
): Promise<Response> {
  try {
    const service = deps?.service ?? defaultService;
    const url = new URL(request.url);
    const queryTeamId = url.searchParams.get("teamId");
    const queryId = url.searchParams.get("id");

    let rawInput: Record<string, unknown>;
    if (queryTeamId && queryId) {
      rawInput = { teamId: queryTeamId, id: queryId };
    } else {
      rawInput = await readJsonBody(request);
    }

    const parsed = deleteVdrSemanticSearchSchema.parse(rawInput);
    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps?.authDeps,
    });

    const result = await service.deleteIndex({
      id: parsed.id,
      teamId: auth.teamId,
    });

    return jsonResponse(
      {
        ok: true,
        featureId: VDR_SEMANTIC_SEARCH_FEATURE_ID,
        data: result,
      },
      200,
    );
  } catch (err) {
    return handleError(err);
  }
}
