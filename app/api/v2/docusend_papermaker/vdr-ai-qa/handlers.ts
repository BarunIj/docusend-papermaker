import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import {
  createSseProgressResponse,
  EnvConfigError,
} from "@/lib/api/v2/docusend-env";
import { PrismaVdrAiQaRepository } from "@/lib/vdr-ai-qa/repository";
import {
  createVdrAiQaSchema,
  deleteVdrAiQaQuerySchema,
  listVdrAiQaQuerySchema,
  parseVdrSchema,
  patchVdrAiQaSchema,
} from "@/lib/vdr-ai-qa/schema";
import { VdrAiQaService } from "@/lib/vdr-ai-qa/service";
import { VdrAiQaError } from "@/lib/vdr-ai-qa/types";

let defaultService: VdrAiQaService | null = null;

function getDefaultService(): VdrAiQaService {
  if (!defaultService) {
    defaultService = new VdrAiQaService(new PrismaVdrAiQaRepository());
  }
  return defaultService;
}

function jsonNoStore(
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
  if (error instanceof VdrAiQaError) {
    return jsonNoStore(
      {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
        },
      },
      error.httpStatus,
      error.retryAfterSec !== undefined
        ? { "retry-after": String(error.retryAfterSec) }
        : undefined,
    );
  }
  if (error instanceof EnvConfigError) {
    return jsonNoStore(
      { error: { code: error.code, message: error.message } },
      error.httpStatus,
    );
  }
  return jsonNoStore(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "Unexpected VDR AI Q&A error.",
      },
    },
    500,
  );
}

export interface VdrAiQaHandlerDeps {
  authDeps?: Partial<AuthDependencies>;
  service?: VdrAiQaService;
}

export async function handleGetVdrAiQa(
  request: Request,
  deps?: VdrAiQaHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const teamId = url.searchParams.get("teamId") ?? "";
    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps?.authDeps,
    });
    const query = parseVdrSchema(listVdrAiQaQuerySchema, {
      dataroomId: url.searchParams.get("dataroomId") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
    });
    const service = deps?.service ?? getDefaultService();
    const items = await service.listQueries({
      teamId: auth.teamId,
      dataroomId: query.dataroomId,
      limit: query.limit,
    });
    return jsonNoStore({ data: items, count: items.length }, 200);
  } catch (error) {
    return mapError(error);
  }
}

export async function handlePostVdrAiQa(
  request: Request,
  deps?: VdrAiQaHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const teamId = url.searchParams.get("teamId") ?? "";
    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps?.authDeps,
    });
    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      throw new VdrAiQaError(
        400,
        "VALIDATION_ERROR",
        "Body must be valid JSON.",
      );
    }
    const parsed = parseVdrSchema(createVdrAiQaSchema, raw);
    const service = deps?.service ?? getDefaultService();
    const idempotencyHeader =
      request.headers.get("idempotency-key") ?? undefined;
    const result = await service.executeQuery({
      teamId: auth.teamId,
      actorUserId: auth.userId,
      dataroomId: parsed.dataroomId,
      question: parsed.question,
      idempotencyKey: parsed.idempotencyKey ?? idempotencyHeader,
      allowedDocumentIds: parsed.allowedDocumentIds,
      candidateChunks: parsed.candidateChunks,
      simulateProviderFailure: parsed.simulateProviderFailure,
    });

    if (wantsSse(request, url)) {
      return createSseProgressResponse(
        [
          {
            event: "progress",
            data: {
              stage: "R22_PREFILTER_COMPLETE",
              citationCount: result.record.citationCount,
            },
          },
          {
            event: "completed",
            data: {
              data: result.record,
              cloudEvent: result.cloudEvent,
              idempotentReplay: result.idempotentReplay,
            },
          },
        ],
        result.idempotentReplay ? 200 : 201,
      );
    }

    return jsonNoStore(
      {
        data: result.record,
        cloudEvent: result.cloudEvent,
        idempotentReplay: result.idempotentReplay,
      },
      result.idempotentReplay ? 200 : 201,
    );
  } catch (error) {
    return mapError(error);
  }
}

export async function handlePatchVdrAiQa(
  request: Request,
  deps?: VdrAiQaHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const teamId = url.searchParams.get("teamId") ?? "";
    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps?.authDeps,
    });
    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      throw new VdrAiQaError(
        400,
        "VALIDATION_ERROR",
        "Body must be valid JSON.",
      );
    }
    const parsed = parseVdrSchema(patchVdrAiQaSchema, raw);
    const service = deps?.service ?? getDefaultService();
    const result = await service.updateQuery({
      teamId: auth.teamId,
      id: parsed.id,
      expectedVersion: parsed.expectedVersion,
      status: parsed.status,
      reviewerNote: parsed.reviewerNote,
    });
    return jsonNoStore(
      { data: result.record, cloudEvent: result.cloudEvent },
      200,
    );
  } catch (error) {
    return mapError(error);
  }
}

export async function handleDeleteVdrAiQa(
  request: Request,
  deps?: VdrAiQaHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const teamId = url.searchParams.get("teamId") ?? "";
    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN"],
      deps: deps?.authDeps,
    });
    const parsed = parseVdrSchema(deleteVdrAiQaQuerySchema, {
      id: url.searchParams.get("id") ?? "",
    });
    const service = deps?.service ?? getDefaultService();
    await service.deleteQuery(auth.teamId, parsed.id);
    return jsonNoStore({ deleted: true, id: parsed.id }, 200);
  } catch (error) {
    return mapError(error);
  }
}
