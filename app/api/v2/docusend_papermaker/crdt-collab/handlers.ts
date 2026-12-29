import { ZodError } from "zod";
import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  CrdtCollabError,
  CrdtCollabService,
  FEATURE_ID,
  createCrdtSnapshotSchema,
  deleteCrdtSnapshotSchema,
  listCrdtSnapshotsQuerySchema,
  mergeCrdtSnapshotSchema,
} from "@/lib/crdt-collab";

export interface CrdtCollabHandlerDeps {
  service?: CrdtCollabService;
  authDeps?: Partial<AuthDependencies>;
}

let defaultService: CrdtCollabService | null = null;

function getService(deps?: CrdtCollabHandlerDeps): CrdtCollabService {
  if (deps?.service) {
    return deps.service;
  }
  if (!defaultService) {
    defaultService = new CrdtCollabService();
  }
  return defaultService;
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

function handleError(err: unknown): Response {
  if (err instanceof AuthGuardError) {
    return jsonResponse(
      {
        featureId: FEATURE_ID,
        error: {
          code: err.code,
          message: err.message,
        },
      },
      err.httpStatus,
    );
  }

  if (err instanceof CrdtCollabError) {
    const extraHeaders: Record<string, string> = {};
    if (err.retryAfterSec !== undefined) {
      extraHeaders["retry-after"] = String(err.retryAfterSec);
    }
    return jsonResponse(
      {
        featureId: FEATURE_ID,
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
      },
      err.httpStatus,
      extraHeaders,
    );
  }

  if (err instanceof ZodError) {
    return jsonResponse(
      {
        featureId: FEATURE_ID,
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid request payload or query parameters.",
          issues: err.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        },
      },
      400,
    );
  }

  if (err instanceof EnvConfigError) {
    return jsonResponse(
      {
        featureId: FEATURE_ID,
        error: {
          code: err.code,
          message: err.message,
        },
      },
      err.httpStatus,
    );
  }

  return jsonResponse(
    {
      featureId: FEATURE_ID,
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred.",
      },
    },
    500,
  );
}

async function parseJsonObject(
  request: Request,
): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    throw new CrdtCollabError(
      400,
      "VALIDATION_ERROR",
      "Request body must be valid JSON.",
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CrdtCollabError(
      400,
      "VALIDATION_ERROR",
      "Request body must be a JSON object.",
    );
  }
  return parsed as Record<string, unknown>;
}

export async function handleGetCrdtCollab(
  request: Request,
  deps?: CrdtCollabHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const rawQuery = {
      teamId: url.searchParams.get("teamId") ?? "",
      documentId: url.searchParams.get("documentId") ?? undefined,
      roomId: url.searchParams.get("roomId") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
      offset: url.searchParams.get("offset") ?? undefined,
    };

    const query = listCrdtSnapshotsQuerySchema.parse(rawQuery);
    const auth = await requireTeamAuth({
      request,
      teamId: query.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps?.authDeps,
    });

    const service = getService(deps);
    const result = await service.listSnapshots({
      ...query,
      teamId: auth.teamId,
    });

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        teamId: auth.teamId,
        items: result.items,
        total: result.total,
        degraded: result.degraded,
        event: result.event,
      },
      200,
    );
  } catch (err) {
    return handleError(err);
  }
}

export async function handlePostCrdtCollab(
  request: Request,
  deps?: CrdtCollabHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const body = await parseJsonObject(request);
    const headerIdempotencyKey = request.headers.get("idempotency-key")?.trim();

    const candidate = {
      ...body,
      teamId:
        typeof body.teamId === "string" && body.teamId.trim()
          ? body.teamId
          : (url.searchParams.get("teamId") ?? ""),
      idempotencyKey:
        typeof body.idempotencyKey === "string" && body.idempotencyKey.trim()
          ? body.idempotencyKey
          : (headerIdempotencyKey ?? ""),
    };

    const parsed = createCrdtSnapshotSchema.parse(candidate);
    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps?.authDeps,
    });

    const service = getService(deps);
    const result = await service.createSnapshot({
      ...parsed,
      teamId: auth.teamId,
      createdByUserId: auth.userId,
    });

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        snapshot: result.data,
        idempotentReplay: result.idempotentReplay,
        event: result.event,
      },
      result.idempotentReplay ? 200 : 201,
    );
  } catch (err) {
    return handleError(err);
  }
}

export async function handlePatchCrdtCollab(
  request: Request,
  deps?: CrdtCollabHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const body = await parseJsonObject(request);
    const candidate = {
      ...body,
      teamId:
        typeof body.teamId === "string" && body.teamId.trim()
          ? body.teamId
          : (url.searchParams.get("teamId") ?? ""),
    };

    const parsed = mergeCrdtSnapshotSchema.parse(candidate);
    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps?.authDeps,
    });

    const service = getService(deps);
    const result = await service.mergeSnapshot({
      ...parsed,
      teamId: auth.teamId,
      updatedByUserId: auth.userId,
    });

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        snapshot: result.data,
        ...(result.merge ? { merge: result.merge } : {}),
        event: result.event,
      },
      200,
    );
  } catch (err) {
    return handleError(err);
  }
}

export async function handleDeleteCrdtCollab(
  request: Request,
  deps?: CrdtCollabHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    let teamId = url.searchParams.get("teamId") ?? "";
    let id = url.searchParams.get("id") ?? "";

    if (!teamId || !id) {
      const contentType = request.headers.get("content-type") ?? "";
      if (contentType.toLowerCase().includes("application/json")) {
        const body = await parseJsonObject(request);
        if (!teamId && typeof body.teamId === "string") {
          teamId = body.teamId;
        }
        if (!id && typeof body.id === "string") {
          id = body.id;
        }
      }
    }

    const parsed = deleteCrdtSnapshotSchema.parse({ teamId, id });
    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps?.authDeps,
    });

    const service = getService(deps);
    const result = await service.deleteSnapshot(
      auth.teamId,
      parsed.id,
      auth.userId,
    );

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        deleted: result.deleted,
        id: result.id,
        teamId: result.teamId,
        event: result.event,
      },
      200,
    );
  } catch (err) {
    return handleError(err);
  }
}
