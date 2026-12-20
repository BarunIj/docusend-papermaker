import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { PrismaInvestorAnalyticsRepository } from "@/lib/investor-analytics/repository";
import { InvestorAnalyticsService } from "@/lib/investor-analytics/service";
import { InvestorAnalyticsError } from "@/lib/investor-analytics/types";

export interface InvestorAnalyticsHandlerDeps {
  authDeps?: Partial<AuthDependencies>;
  service?: InvestorAnalyticsService;
}

function getService(
  deps?: InvestorAnalyticsHandlerDeps,
): InvestorAnalyticsService {
  return (
    deps?.service ??
    new InvestorAnalyticsService(new PrismaInvestorAnalyticsRepository())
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
  if (error instanceof InvestorAnalyticsError) {
    return jsonResponse(
      { error: { code: error.code, message: error.message } },
      error.httpStatus,
    );
  }
  return jsonResponse(
    {
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "Unexpected error processing investor analytics request.",
      },
    },
    500,
  );
}

export async function handleListAnalyticsSessions(
  request: Request,
  deps?: InvestorAnalyticsHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const teamId = url.searchParams.get("teamId")?.trim() ?? "";
    const documentId = url.searchParams.get("documentId")?.trim() || undefined;
    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps?.authDeps,
    });
    const service = getService(deps);
    const sessions = await service.listSessions(auth.teamId, documentId);
    return jsonResponse({
      teamId: auth.teamId,
      degraded: service.isTenantDegraded(auth.teamId),
      sessions,
    });
  } catch (error) {
    return handleError(error);
  }
}

export async function handleCreateAnalyticsSession(
  request: Request,
  deps?: InvestorAnalyticsHandlerDeps,
): Promise<Response> {
  try {
    let body: {
      teamId?: string;
      documentId?: string;
      linkId?: string;
      viewerIdentifier?: string;
      totalPages?: number;
      idempotencyKey?: string;
    };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return jsonResponse(
        { error: { code: "INVALID_JSON", message: "Malformed JSON body." } },
        400,
      );
    }

    const url = new URL(request.url);
    const teamId =
      body.teamId?.trim() || url.searchParams.get("teamId")?.trim() || "";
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
    const result = await service.createSession({
      teamId: auth.teamId,
      idempotencyKey,
      documentId: body.documentId ?? "",
      linkId: body.linkId ?? "",
      viewerIdentifier: body.viewerIdentifier ?? "",
      totalPages: body.totalPages ?? 0,
      createdByUserId: auth.userId,
    });

    return jsonResponse(result, result.idempotentReplay ? 200 : 201);
  } catch (error) {
    return handleError(error);
  }
}

export async function handleRecordPageDwell(
  request: Request,
  deps?: InvestorAnalyticsHandlerDeps,
): Promise<Response> {
  try {
    let body: {
      teamId?: string;
      sessionId?: string;
      expectedVersion?: number;
      pageNumber?: number;
      enteredAtMs?: number;
      exitedAtMs?: number;
    };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return jsonResponse(
        { error: { code: "INVALID_JSON", message: "Malformed JSON body." } },
        400,
      );
    }

    const url = new URL(request.url);
    const teamId =
      body.teamId?.trim() || url.searchParams.get("teamId")?.trim() || "";
    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps?.authDeps,
    });

    const service = getService(deps);
    const result = await service.recordPageDwell({
      teamId: auth.teamId,
      sessionId: body.sessionId?.trim() ?? "",
      expectedVersion: body.expectedVersion ?? 0,
      pageNumber: body.pageNumber ?? 0,
      enteredAtMs: body.enteredAtMs ?? 0,
      exitedAtMs: body.exitedAtMs ?? 0,
    });

    return jsonResponse(result, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDeleteAnalyticsSession(
  request: Request,
  deps?: InvestorAnalyticsHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const teamId = url.searchParams.get("teamId")?.trim() ?? "";
    const sessionId = url.searchParams.get("sessionId")?.trim() ?? "";
    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN"],
      deps: deps?.authDeps,
    });
    if (!sessionId) {
      return jsonResponse(
        {
          error: {
            code: "MISSING_SESSION_ID",
            message: "sessionId is required.",
          },
        },
        400,
      );
    }
    const service = getService(deps);
    const result = await service.deleteSession(auth.teamId, sessionId);
    return jsonResponse(result, 200);
  } catch (error) {
    return handleError(error);
  }
}
