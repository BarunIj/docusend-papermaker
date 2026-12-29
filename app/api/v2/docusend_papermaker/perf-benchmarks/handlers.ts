import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import {
  createSseProgressResponse,
  EnvConfigError,
} from "@/lib/api/v2/docusend-env";
import { PrismaPerfBenchmarksRepository } from "@/lib/perf-benchmarks/repository";
import {
  createPerfBenchmarkSchema,
  deletePerfBenchmarkQuerySchema,
  listPerfBenchmarksQuerySchema,
  patchPerfBenchmarkSchema,
} from "@/lib/perf-benchmarks/schema";
import { PerfBenchmarksService } from "@/lib/perf-benchmarks/service";
import { PerfBenchmarkError } from "@/lib/perf-benchmarks/types";

let defaultService: PerfBenchmarksService | null = null;

function getDefaultService(): PerfBenchmarksService {
  if (!defaultService) {
    defaultService = new PerfBenchmarksService(
      new PrismaPerfBenchmarksRepository(),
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

function wantsSse(request: Request, url: URL): boolean {
  return (
    (request.headers.get("accept") ?? "")
      .toLowerCase()
      .includes("text/event-stream") ||
    url.searchParams.get("stream") === "true"
  );
}

function mapError(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonNoStore(
      { error: { code: error.code, message: error.message } },
      error.httpStatus,
    );
  }
  if (error instanceof PerfBenchmarkError) {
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

export interface PerfBenchmarksHandlerDeps {
  service?: PerfBenchmarksService;
  authDeps?: AuthDependencies;
}

export async function handleGetPerfBenchmarks(
  request: Request,
  deps?: PerfBenchmarksHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = listPerfBenchmarksQuerySchema.safeParse({
      teamId: url.searchParams.get("teamId") ?? "",
      routeKey: url.searchParams.get("routeKey") ?? undefined,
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
    const result = await service.listRuns(parsed.data);

    if (wantsSse(request, url)) {
      return createSseProgressResponse([
        {
          event: "snapshot",
          data: {
            teamId: parsed.data.teamId,
            count: result.items.length,
            coalesced: result.coalesced,
            degraded: result.degraded,
          },
        },
        {
          event: "complete",
          data: { items: result.items },
        },
      ]);
    }

    return jsonNoStore(
      {
        items: result.items,
        degraded: result.degraded,
        coalesced: result.coalesced,
      },
      200,
    );
  } catch (err) {
    return mapError(err);
  }
}

export async function handlePostPerfBenchmarks(
  request: Request,
  deps?: PerfBenchmarksHandlerDeps,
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

    const parsed = createPerfBenchmarkSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonNoStore(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid benchmark payload",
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
    const result = await service.createRun(parsed.data, auth.userId);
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

export async function handlePatchPerfBenchmarks(
  request: Request,
  deps?: PerfBenchmarksHandlerDeps,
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

    const parsed = patchPerfBenchmarkSchema.safeParse(rawBody);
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
    const result = await service.updateRun(parsed.data);
    return jsonNoStore({ item: result.record, event: result.event }, 200);
  } catch (err) {
    return mapError(err);
  }
}

export async function handleDeletePerfBenchmarks(
  request: Request,
  deps?: PerfBenchmarksHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = deletePerfBenchmarkQuerySchema.safeParse({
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
    const result = await service.deleteRun(parsed.data.teamId, parsed.data.id);
    return jsonNoStore({ deleted: result.deleted, id: parsed.data.id }, 200);
  } catch (err) {
    return mapError(err);
  }
}
