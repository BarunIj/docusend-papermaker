import { ZodError } from "zod";

import {
  type AuthDependencies,
  AuthGuardError,
  requireTeamAuth,
} from "@/lib/api/v2/docusend-auth";
import {
  createSseProgressResponse,
  EnvConfigError,
  type SseProgressFrame,
} from "@/lib/api/v2/docusend-env";
import {
  createCheckpointSchema,
  deleteCheckpointSchema,
  getDefaultHybridSearchService,
  HybridSearchError,
  type HybridSearchService,
  queryHybridSearchSchema,
  updateCheckpointSchema,
} from "@/lib/hybrid-search";

export interface HybridSearchHandlerDeps {
  service?: HybridSearchService;
  authDeps?: Partial<AuthDependencies>;
}

function jsonResponse(
  body: unknown,
  status = 200,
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

function wantsSseStream(request: Request, url: URL): boolean {
  const accept = request.headers.get("accept") ?? "";
  if (accept.toLowerCase().includes("text/event-stream")) {
    return true;
  }
  const streamParam = url.searchParams.get("stream");
  return streamParam === "true" || streamParam === "1";
}

function parseQueryEmbeddingParam(raw: string | null): number[] | undefined {
  if (!raw || !raw.trim()) return undefined;
  const trimmed = raw.trim();
  if (trimmed.startsWith("[")) {
    const parsed: unknown = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) {
      throw new HybridSearchError(
        400,
        "INVALID_QUERY_EMBEDDING",
        "queryEmbedding must be a JSON array of finite numbers.",
      );
    }
    return parsed.map((n) => Number(n));
  }
  return trimmed.split(",").map((part) => Number(part.trim()));
}

async function parseJsonBody(
  request: Request,
): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new HybridSearchError(
        400,
        "INVALID_JSON_BODY",
        "Request body must be a JSON object.",
      );
    }
    return body as Record<string, unknown>;
  } catch (error) {
    if (error instanceof HybridSearchError) throw error;
    throw new HybridSearchError(
      400,
      "INVALID_JSON_BODY",
      "Malformed JSON request body.",
    );
  }
}

function handleError(error: unknown): Response {
  if (error instanceof ZodError) {
    return jsonResponse(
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
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      {
        error: {
          code: error.code,
          message: error.message,
        },
      },
      error.httpStatus,
    );
  }
  if (error instanceof HybridSearchError) {
    const extraHeaders: Record<string, string> = {};
    if (
      error.httpStatus === 429 &&
      typeof error.details?.retryAfterSec === "number"
    ) {
      extraHeaders["retry-after"] = String(error.details.retryAfterSec);
    }
    return jsonResponse(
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
    return jsonResponse(
      {
        error: {
          code: error.code,
          message: error.message,
        },
      },
      error.httpStatus,
    );
  }
  return jsonResponse(
    {
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message:
          error instanceof Error ? error.message : "Unexpected server error.",
      },
    },
    500,
  );
}

export async function handleGetHybridSearch(
  request: Request,
  deps?: HybridSearchHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const rawTeamId = url.searchParams.get("teamId") ?? "";
    const parsedQuery = queryHybridSearchSchema.parse({
      teamId: rawTeamId,
      id: url.searchParams.get("id") ?? undefined,
      indexName: url.searchParams.get("indexName") ?? undefined,
      query: url.searchParams.get("query") ?? undefined,
      queryEmbedding: parseQueryEmbeddingParam(
        url.searchParams.get("queryEmbedding"),
      ),
      topK: url.searchParams.get("topK") ?? 10,
      stream: wantsSseStream(request, url),
    });

    const actor = await requireTeamAuth({
      request,
      teamId: parsedQuery.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? getDefaultHybridSearchService();
    const isSse = wantsSseStream(request, url);

    if (parsedQuery.query) {
      const searchResult = await service.executeHybridSearch(actor, {
        indexName: parsedQuery.indexName,
        checkpointId: parsedQuery.id,
        query: parsedQuery.query,
        queryEmbedding: parsedQuery.queryEmbedding,
        topK: parsedQuery.topK,
      });

      if (isSse) {
        const frames: SseProgressFrame[] = [
          {
            event: "progress",
            data: {
              stage: "acl_prefilter",
              teamId: actor.teamId,
              totalCandidates: searchResult.totalCandidates,
              aclFilteredCount: searchResult.aclFilteredCount,
            },
          },
          {
            event: "progress",
            data: {
              stage: "rrf_fusion",
              indexName: searchResult.indexName,
              hitCount: searchResult.hits.length,
            },
          },
          {
            event: "result",
            data: searchResult as unknown as Record<string, unknown>,
          },
        ];
        return createSseProgressResponse(frames, 200);
      }

      return jsonResponse(searchResult, 200);
    }

    if (parsedQuery.id) {
      const checkpoint = await service.getCheckpoint(actor, parsedQuery.id);
      if (isSse) {
        return createSseProgressResponse(
          [
            {
              event: "result",
              data: { checkpoint } as unknown as Record<string, unknown>,
            },
          ],
          200,
        );
      }
      return jsonResponse({ checkpoint }, 200);
    }

    const checkpoints = await service.listCheckpoints(
      actor,
      parsedQuery.indexName,
    );
    if (isSse) {
      return createSseProgressResponse(
        [
          {
            event: "progress",
            data: {
              stage: "list_checkpoints",
              teamId: actor.teamId,
              count: checkpoints.length,
            },
          },
          {
            event: "result",
            data: { checkpoints } as unknown as Record<string, unknown>,
          },
        ],
        200,
      );
    }

    return jsonResponse({ checkpoints }, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePostHybridSearch(
  request: Request,
  deps?: HybridSearchHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const rawBody = await parseJsonBody(request);
    const parsed = createCheckpointSchema.parse(rawBody);

    const actor = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? getDefaultHybridSearchService();
    const mutation = await service.createCheckpoint(actor, parsed);

    let searchResult = undefined;
    if (parsed.query) {
      searchResult = await service.executeHybridSearch(actor, {
        checkpointId: mutation.checkpoint.id,
        indexName: mutation.checkpoint.indexName,
        query: parsed.query,
        queryEmbedding: parsed.queryEmbedding,
        topK: parsed.topK,
      });
    }

    const status = mutation.idempotencyReplay ? 200 : 201;
    const responseBody = {
      ...mutation,
      ...(searchResult ? { searchResult } : {}),
    };

    if (wantsSseStream(request, url)) {
      const frames: SseProgressFrame[] = [
        {
          event: "progress",
          data: {
            stage: "checkpoint_sync",
            checkpointId: mutation.checkpoint.id,
            cursorToken: mutation.checkpoint.cursorToken,
            idempotencyReplay: mutation.idempotencyReplay,
          },
        },
        {
          event: "result",
          data: responseBody as unknown as Record<string, unknown>,
        },
      ];
      return createSseProgressResponse(frames, status);
    }

    return jsonResponse(responseBody, status);
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePatchHybridSearch(
  request: Request,
  deps?: HybridSearchHandlerDeps,
): Promise<Response> {
  try {
    const rawBody = await parseJsonBody(request);
    const parsed = updateCheckpointSchema.parse(rawBody);

    const actor = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? getDefaultHybridSearchService();
    const mutation = await service.updateCheckpoint(actor, parsed);

    return jsonResponse(mutation, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDeleteHybridSearch(
  request: Request,
  deps?: HybridSearchHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    let rawInput: Record<string, unknown>;
    const queryTeamId = url.searchParams.get("teamId");
    const queryId = url.searchParams.get("id");
    if (queryTeamId && queryId) {
      rawInput = { teamId: queryTeamId, id: queryId };
    } else {
      rawInput = await parseJsonBody(request);
    }

    const parsed = deleteCheckpointSchema.parse(rawInput);

    const actor = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? getDefaultHybridSearchService();
    const deleted = await service.deleteCheckpoint(actor, parsed.id);

    return jsonResponse(deleted, 200);
  } catch (error) {
    return handleError(error);
  }
}
