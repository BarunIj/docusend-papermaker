import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  createQaThreadSchema,
  deleteQaThreadSchema,
  listQaThreadsQuerySchema,
  PageAnchoredQaError,
  PageAnchoredQaService,
  PrismaPageAnchoredQaRepository,
  updateQaThreadSchema,
} from "@/lib/page-anchored-qa";

export interface PageAnchoredQaHandlerDeps {
  service?: PageAnchoredQaService;
  authDeps?: Partial<AuthDependencies>;
}

const DEFAULT_JSON_HEADERS: Record<string, string> = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
};

function jsonResponse(
  body: unknown,
  status: number,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...DEFAULT_JSON_HEADERS,
      ...(extraHeaders ?? {}),
    },
  });
}

function handleError(err: unknown): Response {
  if (err instanceof AuthGuardError) {
    return jsonResponse(
      { error: err.code, message: err.message },
      err.httpStatus,
    );
  }
  if (err instanceof PageAnchoredQaError) {
    const extra: Record<string, string> | undefined =
      err.httpStatus === 429 && err.retryAfterSec
        ? { "retry-after": String(err.retryAfterSec) }
        : undefined;
    return jsonResponse(
      { error: err.code, message: err.message },
      err.httpStatus,
      extra,
    );
  }
  if (err instanceof EnvConfigError) {
    return jsonResponse(
      { error: err.code, message: err.message },
      err.httpStatus,
    );
  }
  return jsonResponse(
    { error: "INTERNAL_ERROR", message: "Unexpected server error." },
    500,
  );
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new PageAnchoredQaError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
}

function extractTeamIdFromBody(body: unknown): string {
  if (body && typeof body === "object" && "teamId" in body) {
    const val = (body as { teamId?: unknown }).teamId;
    if (typeof val === "string") {
      return val;
    }
  }
  return "";
}

export function createPageAnchoredQaHandlers(
  deps: PageAnchoredQaHandlerDeps = {},
) {
  const service =
    deps.service ??
    new PageAnchoredQaService({
      repository: new PrismaPageAnchoredQaRepository(),
    });

  async function GET(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      const rawQuery = {
        teamId: url.searchParams.get("teamId") ?? "",
        documentId: url.searchParams.get("documentId") ?? undefined,
        bidderGroupId: url.searchParams.get("bidderGroupId") ?? undefined,
        pageNumber: url.searchParams.get("pageNumber") ?? undefined,
        status: url.searchParams.get("status") ?? undefined,
        limit: url.searchParams.get("limit") ?? undefined,
      };

      const parsed = listQaThreadsQuerySchema.safeParse(rawQuery);
      if (!parsed.success) {
        return jsonResponse(
          {
            error: "VALIDATION_ERROR",
            message: "Invalid query parameters.",
            details: parsed.error.flatten(),
          },
          400,
        );
      }

      const auth = await requireTeamAuth({
        request,
        teamId: parsed.data.teamId,
        deps: deps.authDeps,
      });

      const threads = await service.listThreads(auth, parsed.data);
      const degraded = threads.some((t) => t.status === "DEGRADED");
      return jsonResponse({ threads, count: threads.length, degraded }, 200);
    } catch (err) {
      return handleError(err);
    }
  }

  async function POST(request: Request): Promise<Response> {
    try {
      const rawBody = await parseJsonBody(request);
      const headerIdempotencyKey = request.headers.get("idempotency-key");
      const candidateBody =
        rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
          ? {
              ...(rawBody as Record<string, unknown>),
              idempotencyKey:
                (rawBody as Record<string, unknown>).idempotencyKey ??
                headerIdempotencyKey ??
                undefined,
            }
          : rawBody;

      const parsed = createQaThreadSchema.safeParse(candidateBody);
      if (!parsed.success) {
        return jsonResponse(
          {
            error: "VALIDATION_ERROR",
            message: "Invalid request payload.",
            details: parsed.error.flatten(),
          },
          400,
        );
      }

      const auth = await requireTeamAuth({
        request,
        teamId: parsed.data.teamId,
        deps: deps.authDeps,
      });

      const result = await service.createThread(auth, parsed.data);
      const statusCode = result.idempotentReplay ? 200 : 201;
      return jsonResponse(result, statusCode);
    } catch (err) {
      return handleError(err);
    }
  }

  async function PATCH(request: Request): Promise<Response> {
    try {
      const rawBody = await parseJsonBody(request);
      const parsed = updateQaThreadSchema.safeParse(rawBody);
      if (!parsed.success) {
        return jsonResponse(
          {
            error: "VALIDATION_ERROR",
            message: "Invalid update payload.",
            details: parsed.error.flatten(),
          },
          400,
        );
      }

      const auth = await requireTeamAuth({
        request,
        teamId: parsed.data.teamId,
        deps: deps.authDeps,
      });

      const result = await service.updateThread(auth, parsed.data);
      return jsonResponse(result, 200);
    } catch (err) {
      return handleError(err);
    }
  }

  async function DELETE(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      let rawInput: Record<string, unknown> = {
        teamId: url.searchParams.get("teamId") ?? "",
        id: url.searchParams.get("id") ?? "",
        bidderGroupId: url.searchParams.get("bidderGroupId") ?? undefined,
      };

      if (!rawInput.teamId || !rawInput.id) {
        const body = await parseJsonBody(request);
        if (body && typeof body === "object" && !Array.isArray(body)) {
          const obj = body as Record<string, unknown>;
          rawInput = {
            teamId: rawInput.teamId || extractTeamIdFromBody(obj),
            id: rawInput.id || obj.id,
            bidderGroupId: rawInput.bidderGroupId ?? obj.bidderGroupId,
          };
        }
      }

      const parsed = deleteQaThreadSchema.safeParse(rawInput);
      if (!parsed.success) {
        return jsonResponse(
          {
            error: "VALIDATION_ERROR",
            message: "Invalid delete parameters.",
            details: parsed.error.flatten(),
          },
          400,
        );
      }

      const auth = await requireTeamAuth({
        request,
        teamId: parsed.data.teamId,
        deps: deps.authDeps,
      });

      const result = await service.deleteThread(auth, parsed.data);
      return jsonResponse(result, 200);
    } catch (err) {
      return handleError(err);
    }
  }

  return { GET, POST, PATCH, DELETE };
}
