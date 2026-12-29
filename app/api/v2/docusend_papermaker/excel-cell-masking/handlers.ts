import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  createPolicyBodySchema,
  deletePolicyQuerySchema,
  ExcelCellMaskingService,
  ExcelCellMaskingServiceError,
  listPoliciesQuerySchema,
  updatePolicyBodySchema,
} from "@/lib/excel-cell-masking";

const NO_STORE_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
};

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...NO_STORE_HEADERS,
      ...(extraHeaders ?? {}),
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
  if (error instanceof ExcelCellMaskingServiceError) {
    const extraHeaders =
      error.retryAfterSec !== undefined
        ? { "retry-after": String(error.retryAfterSec) }
        : undefined;
    return jsonResponse(
      { error: { code: error.code, message: error.message } },
      error.httpStatus,
      extraHeaders,
    );
  }
  if (error instanceof EnvConfigError) {
    return jsonResponse(
      { error: { code: error.code, message: error.message } },
      error.httpStatus,
    );
  }
  return jsonResponse(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred.",
      },
    },
    500,
  );
}

export interface HandlerDependencies {
  service?: ExcelCellMaskingService;
  authDeps?: Partial<AuthDependencies>;
}

export function createExcelCellMaskingHandlers(deps: HandlerDependencies = {}) {
  const service = deps.service ?? new ExcelCellMaskingService();

  return {
    async GET(request: Request): Promise<Response> {
      try {
        const url = new URL(request.url);
        const parsed = listPoliciesQuerySchema.safeParse({
          teamId: url.searchParams.get("teamId") ?? "",
          documentId: url.searchParams.get("documentId") ?? undefined,
          status: url.searchParams.get("status") ?? undefined,
        });
        if (!parsed.success) {
          return jsonResponse(
            {
              error: {
                code: "VALIDATION_ERROR",
                message: "Invalid query parameters.",
                issues: parsed.error.issues,
              },
            },
            400,
          );
        }

        await requireTeamAuth({
          request,
          teamId: parsed.data.teamId,
          allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
          deps: deps.authDeps,
        });

        const items = await service.listPolicies(parsed.data);
        return jsonResponse({ items }, 200);
      } catch (error) {
        return handleError(error);
      }
    },

    async POST(request: Request): Promise<Response> {
      try {
        let rawBody: unknown;
        try {
          rawBody = await request.json();
        } catch {
          return jsonResponse(
            {
              error: {
                code: "INVALID_JSON",
                message: "Request body must be valid JSON.",
              },
            },
            400,
          );
        }

        const parsed = createPolicyBodySchema.safeParse(rawBody);
        if (!parsed.success) {
          return jsonResponse(
            {
              error: {
                code: "VALIDATION_ERROR",
                message: "Invalid request payload.",
                issues: parsed.error.issues,
              },
            },
            400,
          );
        }

        const auth = await requireTeamAuth({
          request,
          teamId: parsed.data.teamId,
          allowedRoles: ["ADMIN", "MANAGER"],
          deps: deps.authDeps,
        });

        const result = await service.createPolicy({
          teamId: auth.teamId,
          idempotencyKey: parsed.data.idempotencyKey,
          documentId: parsed.data.documentId,
          maskedTabs: parsed.data.maskedTabs,
          maskedColumns: parsed.data.maskedColumns,
          stripFormulas: parsed.data.stripFormulas,
          allowRawDownload: parsed.data.allowRawDownload,
          sheets: parsed.data.sheets,
          metadata: parsed.data.metadata,
          createdByUserId: auth.userId,
        });

        return jsonResponse(
          {
            item: result.item,
            replayed: result.replayed,
            event: result.event,
          },
          result.replayed ? 200 : 201,
        );
      } catch (error) {
        return handleError(error);
      }
    },

    async PATCH(request: Request): Promise<Response> {
      try {
        let rawBody: unknown;
        try {
          rawBody = await request.json();
        } catch {
          return jsonResponse(
            {
              error: {
                code: "INVALID_JSON",
                message: "Request body must be valid JSON.",
              },
            },
            400,
          );
        }

        const parsed = updatePolicyBodySchema.safeParse(rawBody);
        if (!parsed.success) {
          return jsonResponse(
            {
              error: {
                code: "VALIDATION_ERROR",
                message: "Invalid update payload.",
                issues: parsed.error.issues,
              },
            },
            400,
          );
        }

        const auth = await requireTeamAuth({
          request,
          teamId: parsed.data.teamId,
          allowedRoles: ["ADMIN", "MANAGER"],
          deps: deps.authDeps,
        });

        const result = await service.updatePolicy({
          id: parsed.data.id,
          teamId: auth.teamId,
          expectedVersion: parsed.data.expectedVersion,
          status: parsed.data.status,
          maskedTabs: parsed.data.maskedTabs,
          maskedColumns: parsed.data.maskedColumns,
          stripFormulas: parsed.data.stripFormulas,
          allowRawDownload: parsed.data.allowRawDownload,
          metadata: parsed.data.metadata,
        });

        return jsonResponse(
          {
            item: result.item,
            replayed: result.replayed,
            event: result.event,
          },
          200,
        );
      } catch (error) {
        return handleError(error);
      }
    },

    async DELETE(request: Request): Promise<Response> {
      try {
        const url = new URL(request.url);
        const parsed = deletePolicyQuerySchema.safeParse({
          teamId: url.searchParams.get("teamId") ?? "",
          id: url.searchParams.get("id") ?? "",
        });
        if (!parsed.success) {
          return jsonResponse(
            {
              error: {
                code: "VALIDATION_ERROR",
                message: "Invalid query parameters.",
                issues: parsed.error.issues,
              },
            },
            400,
          );
        }

        const auth = await requireTeamAuth({
          request,
          teamId: parsed.data.teamId,
          allowedRoles: ["ADMIN", "MANAGER"],
          deps: deps.authDeps,
        });

        const result = await service.deletePolicy({
          id: parsed.data.id,
          teamId: auth.teamId,
        });

        return jsonResponse(
          {
            deleted: result.deleted,
            event: result.event,
          },
          200,
        );
      } catch (error) {
        return handleError(error);
      }
    },
  };
}
