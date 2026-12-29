import { ZodError } from "zod";

import {
  type AuthDependencies,
  AuthGuardError,
  type TeamMemberRole,
  requireTeamAuth,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  BILLING_ENTITLEMENTS_FEATURE_ID,
  BillingEntitlementServiceError,
  BillingEntitlementsService,
  PrismaBillingEntitlementsRepository,
  createBillingEntitlementSchema,
  deleteBillingEntitlementSchema,
  listBillingEntitlementsSchema,
  patchBillingEntitlementSchema,
} from "@/lib/billing-entitlements";

export interface BillingEntitlementsHandlerDeps {
  service?: BillingEntitlementsService;
  authDeps?: Partial<AuthDependencies>;
}

const READ_ROLES: TeamMemberRole[] = ["ADMIN", "MANAGER", "MEMBER"];
const WRITE_ROLES: TeamMemberRole[] = ["ADMIN", "MANAGER"];
const DELETE_ROLES: TeamMemberRole[] = ["ADMIN"];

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

async function parseJsonBody(
  request: Request,
): Promise<Record<string, unknown>> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new BillingEntitlementServiceError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new BillingEntitlementServiceError(
      400,
      "INVALID_JSON",
      "Request body must be a JSON object.",
    );
  }
  return raw as Record<string, unknown>;
}

function handleError(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      {
        error: {
          code: error.code,
          message: error.message,
        },
        featureId: BILLING_ENTITLEMENTS_FEATURE_ID,
      },
      error.httpStatus,
    );
  }

  if (error instanceof ZodError) {
    return jsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Request validation failed.",
          issues: error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        },
        featureId: BILLING_ENTITLEMENTS_FEATURE_ID,
      },
      400,
    );
  }

  if (error instanceof BillingEntitlementServiceError) {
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
        degraded: error.details?.degraded === true ? true : undefined,
        featureId: BILLING_ENTITLEMENTS_FEATURE_ID,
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
        featureId: BILLING_ENTITLEMENTS_FEATURE_ID,
      },
      error.httpStatus,
    );
  }

  return jsonResponse(
    {
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message:
          "An unexpected error occurred while processing billing entitlements.",
      },
      featureId: BILLING_ENTITLEMENTS_FEATURE_ID,
    },
    500,
  );
}

export function createBillingEntitlementsHandlers(
  deps: BillingEntitlementsHandlerDeps = {},
) {
  const service =
    deps.service ??
    new BillingEntitlementsService({
      repository: new PrismaBillingEntitlementsRepository(),
    });

  return {
    async GET(request: Request): Promise<Response> {
      try {
        const url = new URL(request.url);
        const rawTeamId = url.searchParams.get("teamId") ?? "";

        const auth = await requireTeamAuth({
          request,
          teamId: rawTeamId,
          allowedRoles: READ_ROLES,
          deps: deps.authDeps,
        });

        const parsed = listBillingEntitlementsSchema.parse({
          teamId: auth.teamId,
          meterKey: url.searchParams.get("meterKey") ?? undefined,
          status: url.searchParams.get("status") ?? undefined,
          planTier: url.searchParams.get("planTier") ?? undefined,
          windowStart: url.searchParams.get("windowStart") ?? undefined,
          windowEnd: url.searchParams.get("windowEnd") ?? undefined,
          limit: url.searchParams.get("limit") ?? undefined,
          offset: url.searchParams.get("offset") ?? undefined,
        });

        const result = await service.listEntitlements(parsed);

        return jsonResponse(
          {
            featureId: BILLING_ENTITLEMENTS_FEATURE_ID,
            teamId: auth.teamId,
            items: result.items,
            total: result.total,
            aggregates: result.aggregates,
            degraded: result.degraded ?? false,
          },
          200,
        );
      } catch (error) {
        return handleError(error);
      }
    },

    async POST(request: Request): Promise<Response> {
      try {
        const url = new URL(request.url);
        const body = await parseJsonBody(request);
        const rawTeamId =
          typeof body.teamId === "string"
            ? body.teamId
            : (url.searchParams.get("teamId") ?? "");

        const auth = await requireTeamAuth({
          request,
          teamId: rawTeamId,
          allowedRoles: WRITE_ROLES,
          deps: deps.authDeps,
        });

        const headerIdempotencyKey = request.headers.get("idempotency-key");
        const parsed = createBillingEntitlementSchema.parse({
          ...body,
          teamId: auth.teamId,
          idempotencyKey:
            typeof body.idempotencyKey === "string" &&
            body.idempotencyKey.trim()
              ? body.idempotencyKey
              : (headerIdempotencyKey ?? ""),
        });

        const result = await service.createEntitlement({
          ...parsed,
          createdByUserId: auth.userId,
        });

        return jsonResponse(
          {
            featureId: BILLING_ENTITLEMENTS_FEATURE_ID,
            item: result.record,
            idempotentReplay: result.idempotentReplay,
            event: result.event,
          },
          result.created ? 201 : 200,
        );
      } catch (error) {
        return handleError(error);
      }
    },

    async PATCH(request: Request): Promise<Response> {
      try {
        const url = new URL(request.url);
        const body = await parseJsonBody(request);
        const rawTeamId =
          typeof body.teamId === "string"
            ? body.teamId
            : (url.searchParams.get("teamId") ?? "");

        const auth = await requireTeamAuth({
          request,
          teamId: rawTeamId,
          allowedRoles: WRITE_ROLES,
          deps: deps.authDeps,
        });

        const parsed = patchBillingEntitlementSchema.parse({
          ...body,
          teamId: auth.teamId,
        });

        const result = await service.updateEntitlement({
          ...parsed,
          updatedByUserId: auth.userId,
        });

        return jsonResponse(
          {
            featureId: BILLING_ENTITLEMENTS_FEATURE_ID,
            item: result.record,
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
        let body: Record<string, unknown> = {};
        const contentLength = request.headers.get("content-length");
        const contentType = request.headers.get("content-type") ?? "";
        if (contentType.includes("application/json") && contentLength !== "0") {
          body = await parseJsonBody(request);
        }

        const rawTeamId =
          typeof body.teamId === "string"
            ? body.teamId
            : (url.searchParams.get("teamId") ?? "");

        const auth = await requireTeamAuth({
          request,
          teamId: rawTeamId,
          allowedRoles: DELETE_ROLES,
          deps: deps.authDeps,
        });

        const parsed = deleteBillingEntitlementSchema.parse({
          id:
            typeof body.id === "string"
              ? body.id
              : (url.searchParams.get("id") ?? ""),
          teamId: auth.teamId,
          expectedVersion:
            body.expectedVersion !== undefined
              ? body.expectedVersion
              : (url.searchParams.get("expectedVersion") ?? undefined),
        });

        const result = await service.deleteEntitlement({
          ...parsed,
          deletedByUserId: auth.userId,
        });

        return jsonResponse(
          {
            featureId: BILLING_ENTITLEMENTS_FEATURE_ID,
            deletedId: result.deletedId,
            teamId: result.teamId,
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
