import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { PrismaTestHardeningRepository } from "@/lib/test-hardening/repository";
import { TestHardeningService } from "@/lib/test-hardening/service";
import {
  TestHardeningError,
  type HardeningRunStatus,
  type TestDagNode,
} from "@/lib/test-hardening/types";

export interface TestHardeningHandlerDeps {
  authDeps?: Partial<AuthDependencies>;
  service?: TestHardeningService;
}

function getService(deps?: TestHardeningHandlerDeps): TestHardeningService {
  return (
    deps?.service ??
    new TestHardeningService(new PrismaTestHardeningRepository())
  );
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function handleError(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      { error: { code: error.code, message: error.message } },
      error.httpStatus,
    );
  }
  if (error instanceof TestHardeningError) {
    return jsonResponse(
      { error: { code: error.code, message: error.message } },
      error.httpStatus,
    );
  }
  return jsonResponse(
    {
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "Unexpected error processing test hardening request.",
      },
    },
    500,
  );
}

function extractTeamIdFromUrl(request: Request): string {
  const url = new URL(request.url);
  return url.searchParams.get("teamId")?.trim() ?? "";
}

export async function handleListHardeningRuns(
  request: Request,
  deps?: TestHardeningHandlerDeps,
): Promise<Response> {
  try {
    const teamId = extractTeamIdFromUrl(request);
    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps?.authDeps,
    });
    const service = getService(deps);
    const runs = await service.listRuns(auth.teamId);
    return jsonResponse({
      teamId: auth.teamId,
      degraded: service.isTenantDegraded(auth.teamId),
      runs,
    });
  } catch (error) {
    return handleError(error);
  }
}

export async function handleCreateHardeningRun(
  request: Request,
  deps?: TestHardeningHandlerDeps,
): Promise<Response> {
  try {
    let body: {
      teamId?: string;
      suiteName?: string;
      dagNodes?: TestDagNode[];
      idempotencyKey?: string;
      metadata?: Record<string, unknown>;
    };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return jsonResponse(
        { error: { code: "INVALID_JSON", message: "Malformed JSON body." } },
        400,
      );
    }

    const teamId = body.teamId?.trim() || extractTeamIdFromUrl(request);
    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps?.authDeps,
    });

    const idempotencyKey =
      request.headers.get("idempotency-key")?.trim() ||
      body.idempotencyKey?.trim() ||
      "";

    const service = getService(deps);
    const result = await service.createRun({
      teamId: auth.teamId,
      idempotencyKey,
      suiteName: body.suiteName ?? "",
      dagNodes: body.dagNodes ?? [],
      metadata: body.metadata,
      createdByUserId: auth.userId,
    });

    return jsonResponse(result, result.idempotentReplay ? 200 : 201);
  } catch (error) {
    return handleError(error);
  }
}

export async function handleUpdateHardeningRun(
  request: Request,
  deps?: TestHardeningHandlerDeps,
): Promise<Response> {
  try {
    let body: {
      teamId?: string;
      runId?: string;
      expectedVersion?: number;
      status?: HardeningRunStatus;
      passedCount?: number;
      failedCount?: number;
      skippedCount?: number;
    };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return jsonResponse(
        { error: { code: "INVALID_JSON", message: "Malformed JSON body." } },
        400,
      );
    }

    const teamId = body.teamId?.trim() || extractTeamIdFromUrl(request);
    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps?.authDeps,
    });

    const service = getService(deps);
    const run = await service.updateRunStatus({
      teamId: auth.teamId,
      runId: body.runId?.trim() ?? "",
      expectedVersion: body.expectedVersion ?? 0,
      status: body.status ?? "RUNNING",
      passedCount: body.passedCount ?? 0,
      failedCount: body.failedCount ?? 0,
      skippedCount: body.skippedCount ?? 0,
    });

    return jsonResponse({ run }, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDeleteHardeningRun(
  request: Request,
  deps?: TestHardeningHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const teamId = extractTeamIdFromUrl(request);
    const runId = url.searchParams.get("runId")?.trim() ?? "";

    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN"],
      deps: deps?.authDeps,
    });

    if (!runId) {
      return jsonResponse(
        { error: { code: "MISSING_RUN_ID", message: "runId is required." } },
        400,
      );
    }

    const service = getService(deps);
    const result = await service.deleteRun(auth.teamId, runId);
    return jsonResponse(result, 200);
  } catch (error) {
    return handleError(error);
  }
}
