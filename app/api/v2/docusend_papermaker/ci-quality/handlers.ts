import { ZodError } from "zod";

import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import {
  createSseProgressResponse,
  EnvConfigError,
  type SseProgressFrame,
} from "@/lib/api/v2/docusend-env";
import {
  CiQualityService,
  CiQualityServiceError,
  createCiQualitySnapshotSchema,
  deleteCiQualitySnapshotSchema,
  listCiQualitySnapshotsQuerySchema,
  updateCiQualitySnapshotSchema,
} from "@/lib/ci-quality";

export interface CiQualityHandlerDeps {
  service?: CiQualityService;
  authDeps?: Partial<AuthDependencies>;
}

const defaultCiQualityService = new CiQualityService();

function getService(deps?: CiQualityHandlerDeps): CiQualityService {
  return deps?.service ?? defaultCiQualityService;
}

function jsonNoStore(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return Response.json(body, {
    status,
    headers: {
      "cache-control": "no-store",
      ...(extraHeaders ?? {}),
    },
  });
}

function wantsSseStream(request: Request): boolean {
  const accept = request.headers.get("accept") ?? "";
  if (accept.toLowerCase().includes("text/event-stream")) {
    return true;
  }
  const url = new URL(request.url);
  return url.searchParams.get("stream") === "true";
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new CiQualityServiceError(
      400,
      "INVALID_JSON_BODY",
      "Request body must be valid JSON.",
    );
  }
}

function handleRouteError(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonNoStore(
      {
        error: {
          code: error.code,
          message: error.message,
        },
      },
      error.httpStatus,
    );
  }

  if (error instanceof ZodError) {
    return jsonNoStore(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Request validation failed.",
          issues: error.issues,
        },
      },
      400,
    );
  }

  if (error instanceof CiQualityServiceError) {
    const extraHeaders = error.retryAfterSec
      ? { "retry-after": String(error.retryAfterSec) }
      : undefined;
    return jsonNoStore(
      {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
        },
      },
      error.httpStatus,
      extraHeaders,
    );
  }

  if (error instanceof EnvConfigError) {
    return jsonNoStore(
      {
        error: {
          code: error.code,
          message: error.message,
        },
      },
      error.httpStatus,
    );
  }

  return jsonNoStore(
    {
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "An unexpected error occurred.",
      },
    },
    500,
  );
}

export async function handleGetCiQuality(
  request: Request,
  deps?: CiQualityHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const queryInput = {
      teamId: url.searchParams.get("teamId") ?? "",
      id: url.searchParams.get("id") ?? undefined,
      suiteName: url.searchParams.get("suiteName") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
    };

    const parsed = listCiQualitySnapshotsQuerySchema.parse(queryInput);

    await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps?.authDeps,
    });

    const service = getService(deps);

    if (parsed.id) {
      const snapshot = await service.getSnapshot(parsed.teamId, parsed.id);
      if (wantsSseStream(request)) {
        const frames: SseProgressFrame[] = [
          {
            event: "progress",
            data: { stage: "fetching_snapshot", snapshotId: parsed.id },
          },
          {
            event: "completed",
            data: { snapshot },
          },
        ];
        return createSseProgressResponse(frames, 200);
      }
      return jsonNoStore({ snapshot }, 200);
    }

    const result = await service.listSnapshots({
      teamId: parsed.teamId,
      suiteName: parsed.suiteName,
      status: parsed.status,
      limit: parsed.limit,
    });

    if (wantsSseStream(request)) {
      const frames: SseProgressFrame[] = [
        {
          event: "progress",
          data: {
            stage: "verifying_snapshots",
            total: result.summary.total,
          },
        },
        {
          event: "completed",
          data: {
            snapshots: result.snapshots,
            summary: result.summary,
          },
        },
      ];
      return createSseProgressResponse(frames, 200);
    }

    return jsonNoStore(result, 200);
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function handlePostCiQuality(
  request: Request,
  deps?: CiQualityHandlerDeps,
): Promise<Response> {
  try {
    const rawBody = await parseJsonBody(request);
    const parsed = createCiQualitySnapshotSchema.parse(rawBody);

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps?.authDeps,
    });

    const service = getService(deps);
    const result = await service.createSnapshot(parsed, auth.userId);
    const status = result.idempotentReplay ? 200 : 201;

    if (wantsSseStream(request)) {
      const frames: SseProgressFrame[] = [
        {
          event: "progress",
          data: {
            stage: "idor_fuzz_and_gate_evaluation",
            suiteName: result.snapshot.suiteName,
            idorFuzzScore: result.snapshot.idorFuzzScore,
            status: result.snapshot.status,
          },
        },
        {
          event: "progress",
          data: {
            stage: "audit_checksum_signed",
            snapshotId: result.snapshot.id,
            idempotentReplay: result.idempotentReplay,
          },
        },
        {
          event: "completed",
          data: {
            snapshot: result.snapshot,
            idempotentReplay: result.idempotentReplay,
            checksumValid: result.checksumValid,
            cloudEvent: result.cloudEvent,
          },
        },
      ];
      return createSseProgressResponse(frames, status);
    }

    return jsonNoStore(result, status);
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function handlePatchCiQuality(
  request: Request,
  deps?: CiQualityHandlerDeps,
): Promise<Response> {
  try {
    const rawBody = await parseJsonBody(request);
    const parsed = updateCiQualitySnapshotSchema.parse(rawBody);

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps?.authDeps,
    });

    const service = getService(deps);
    const result = await service.updateSnapshot(parsed, auth.userId);

    if (wantsSseStream(request)) {
      const frames: SseProgressFrame[] = [
        {
          event: "progress",
          data: {
            stage: "reevaluating_gate",
            snapshotId: result.snapshot.id,
            version: result.snapshot.version,
          },
        },
        {
          event: "completed",
          data: {
            snapshot: result.snapshot,
            checksumValid: result.checksumValid,
            cloudEvent: result.cloudEvent,
          },
        },
      ];
      return createSseProgressResponse(frames, 200);
    }

    return jsonNoStore(result, 200);
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function handleDeleteCiQuality(
  request: Request,
  deps?: CiQualityHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const queryTeamId = url.searchParams.get("teamId");
    const queryId = url.searchParams.get("id");
    const queryExpectedVersion = url.searchParams.get("expectedVersion");

    let rawInput: unknown;
    if (queryTeamId && queryId) {
      rawInput = {
        teamId: queryTeamId,
        id: queryId,
        ...(queryExpectedVersion
          ? { expectedVersion: Number(queryExpectedVersion) }
          : {}),
      };
    } else {
      rawInput = await parseJsonBody(request);
    }

    const parsed = deleteCiQualitySnapshotSchema.parse(rawInput);

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps?.authDeps,
    });

    const service = getService(deps);
    const result = await service.deleteSnapshot(parsed, auth.userId);

    if (wantsSseStream(request)) {
      const frames: SseProgressFrame[] = [
        {
          event: "completed",
          data: {
            deleted: result.deleted,
            id: result.id,
            teamId: result.teamId,
            cloudEvent: result.cloudEvent,
          },
        },
      ];
      return createSseProgressResponse(frames, 200);
    }

    return jsonNoStore(result, 200);
  } catch (error) {
    return handleRouteError(error);
  }
}
