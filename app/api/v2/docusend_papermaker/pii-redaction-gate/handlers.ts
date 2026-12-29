import {
  type AuthDependencies,
  AuthGuardError,
  requireTeamAuth,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  PII_REDACTION_GATE_FEATURE_ID,
  PiiRedactionGateError,
  PiiRedactionGateService,
  PrismaPiiRedactionGateRepository,
  createScanSchema,
  deleteScanSchema,
  listScansQuerySchema,
  updateScanStatusSchema,
} from "@/lib/pii-redaction-gate";

export interface RouteHandlerDeps {
  service?: PiiRedactionGateService;
  authDeps?: Partial<AuthDependencies>;
}

const DEFAULT_SERVICE = new PiiRedactionGateService({
  repository: new PrismaPiiRedactionGateRepository(),
});

function jsonResponse(
  body: unknown,
  status: number,
  extraHeaders?: Record<string, string>,
): Response {
  const headers: Record<string, string> = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...(extraHeaders ?? {}),
  };
  return new Response(JSON.stringify(body), { status, headers });
}

function handleError(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      {
        featureId: PII_REDACTION_GATE_FEATURE_ID,
        error: { code: error.code, message: error.message },
      },
      error.httpStatus,
    );
  }

  if (error instanceof PiiRedactionGateError) {
    const extraHeaders =
      error.retryAfterSec !== undefined
        ? { "retry-after": String(error.retryAfterSec) }
        : undefined;
    return jsonResponse(
      {
        featureId: PII_REDACTION_GATE_FEATURE_ID,
        error: { code: error.code, message: error.message },
      },
      error.httpStatus,
      extraHeaders,
    );
  }

  if (error instanceof EnvConfigError) {
    return jsonResponse(
      {
        featureId: PII_REDACTION_GATE_FEATURE_ID,
        error: { code: error.code, message: error.message },
      },
      error.httpStatus,
    );
  }

  return jsonResponse(
    {
      featureId: PII_REDACTION_GATE_FEATURE_ID,
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred.",
      },
    },
    500,
  );
}

async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new PiiRedactionGateError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
}

export async function handleGet(
  request: Request,
  deps: RouteHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = listScansQuerySchema.safeParse({
      teamId: url.searchParams.get("teamId") ?? "",
      documentId: url.searchParams.get("documentId") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
    });
    if (!parsed.success) {
      return jsonResponse(
        {
          featureId: PII_REDACTION_GATE_FEATURE_ID,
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
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? DEFAULT_SERVICE;
    const records = await service.listScans(auth.teamId, {
      documentId: parsed.data.documentId,
      status: parsed.data.status,
      limit: parsed.data.limit,
    });

    return jsonResponse(
      {
        featureId: PII_REDACTION_GATE_FEATURE_ID,
        teamId: auth.teamId,
        count: records.length,
        items: records,
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePost(
  request: Request,
  deps: RouteHandlerDeps = {},
): Promise<Response> {
  try {
    const raw = await readJsonBody(request);
    const parsed = createScanSchema.safeParse(raw);
    if (!parsed.success) {
      return jsonResponse(
        {
          featureId: PII_REDACTION_GATE_FEATURE_ID,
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
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? DEFAULT_SERVICE;
    const result = await service.createScan(auth.teamId, auth.userId, {
      documentId: parsed.data.documentId,
      idempotencyKey: parsed.data.idempotencyKey,
      content: parsed.data.content,
      allowlist: parsed.data.allowlist,
      metadata: parsed.data.metadata,
    });

    return jsonResponse(
      {
        featureId: PII_REDACTION_GATE_FEATURE_ID,
        deduplicated: result.deduplicated,
        item: result.record,
        event: result.event,
      },
      result.deduplicated ? 200 : 201,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePatch(
  request: Request,
  deps: RouteHandlerDeps = {},
): Promise<Response> {
  try {
    const raw = await readJsonBody(request);
    const parsed = updateScanStatusSchema.safeParse(raw);
    if (!parsed.success) {
      return jsonResponse(
        {
          featureId: PII_REDACTION_GATE_FEATURE_ID,
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid status update payload.",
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

    const service = deps.service ?? DEFAULT_SERVICE;
    const result = await service.updateScanStatus(auth.teamId, auth.userId, {
      id: parsed.data.id,
      expectedVersion: parsed.data.expectedVersion,
      status: parsed.data.status,
      reason: parsed.data.reason,
    });

    return jsonResponse(
      {
        featureId: PII_REDACTION_GATE_FEATURE_ID,
        item: result.record,
        event: result.event,
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDelete(
  request: Request,
  deps: RouteHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const teamIdFromQuery = url.searchParams.get("teamId");
    const idFromQuery = url.searchParams.get("id");

    let rawInput: unknown;
    if (teamIdFromQuery || idFromQuery) {
      rawInput = {
        teamId: teamIdFromQuery ?? "",
        id: idFromQuery ?? "",
      };
    } else {
      rawInput = await readJsonBody(request);
    }

    const parsed = deleteScanSchema.safeParse(rawInput);
    if (!parsed.success) {
      return jsonResponse(
        {
          featureId: PII_REDACTION_GATE_FEATURE_ID,
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid delete parameters.",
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

    const service = deps.service ?? DEFAULT_SERVICE;
    const result = await service.deleteScan(auth.teamId, parsed.data.id);

    return jsonResponse(
      {
        featureId: PII_REDACTION_GATE_FEATURE_ID,
        deleted: result.deleted,
        id: result.id,
        event: result.event,
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}
