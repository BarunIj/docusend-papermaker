import { requireTeamAuth } from "@/lib/api/v2/docusend-auth";
import {
  DynamicWatermarkService,
  type FenceSignals,
  WatermarkError,
  type WatermarkPolicyStatus,
} from "@/lib/dynamic-watermarks";

export type AllowedTeamRole = "ADMIN" | "MANAGER" | "MEMBER";

export interface TeamAuthSuccessLike {
  ok: true;
  userId?: string;
  actorId?: string;
  teamId?: string;
  role?: string;
  auth?: { userId?: string; teamId?: string; role?: string };
  session?: { userId?: string; teamId?: string; role?: string };
}

export interface TeamAuthFailureLike {
  ok: false;
  response?: Response;
  status?: number;
  error?: string;
  code?: string;
}

export type TeamAuthResultLike = TeamAuthSuccessLike | TeamAuthFailureLike;

export type RequireTeamAuthFn = (params: {
  request: Request;
  teamId: string;
  allowedRoles: readonly AllowedTeamRole[];
  deps?: Parameters<typeof requireTeamAuth>[0]["deps"];
}) => Promise<TeamAuthResultLike>;

export interface DynamicWatermarkHandlerDeps {
  service?: DynamicWatermarkService;
  authDeps?: Parameters<typeof requireTeamAuth>[0]["deps"];
  requireTeamAuthOverride?: RequireTeamAuthFn;
}

const NO_STORE_HEADERS: Record<string, string> = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: NO_STORE_HEADERS,
  });
}

function withNoStore(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function getService(
  deps?: DynamicWatermarkHandlerDeps,
): DynamicWatermarkService {
  return deps?.service ?? new DynamicWatermarkService();
}

function extractActorUserId(authResult: TeamAuthSuccessLike): string {
  if (typeof authResult.userId === "string" && authResult.userId.length > 0) {
    return authResult.userId;
  }
  if (typeof authResult.actorId === "string" && authResult.actorId.length > 0) {
    return authResult.actorId;
  }
  if (
    authResult.auth &&
    typeof authResult.auth.userId === "string" &&
    authResult.auth.userId.length > 0
  ) {
    return authResult.auth.userId;
  }
  if (
    authResult.session &&
    typeof authResult.session.userId === "string" &&
    authResult.session.userId.length > 0
  ) {
    return authResult.session.userId;
  }
  return "authenticated-user";
}

async function authenticateRequest(params: {
  request: Request;
  teamId: string;
  allowedRoles: AllowedTeamRole[];
  handlerDeps?: DynamicWatermarkHandlerDeps;
}): Promise<
  | { ok: true; userId: string; teamId: string }
  | { ok: false; response: Response }
> {
  const { request, teamId, allowedRoles, handlerDeps } = params;
  const rawResult = handlerDeps?.requireTeamAuthOverride
    ? await handlerDeps.requireTeamAuthOverride({
        request,
        teamId,
        allowedRoles,
        deps: handlerDeps?.authDeps,
      })
    : ((await requireTeamAuth({
        request,
        teamId,
        allowedRoles,
        deps: handlerDeps?.authDeps,
      })) as unknown as TeamAuthResultLike);

  if (!rawResult || !rawResult.ok) {
    if (
      rawResult &&
      "response" in rawResult &&
      rawResult.response instanceof Response
    ) {
      return { ok: false, response: withNoStore(rawResult.response) };
    }
    const status =
      rawResult && typeof rawResult.status === "number"
        ? rawResult.status
        : 401;
    const error =
      rawResult && typeof rawResult.error === "string"
        ? rawResult.error
        : status === 403
          ? "Forbidden"
          : "Unauthorized";
    return {
      ok: false,
      response: jsonResponse(
        {
          error,
          code:
            rawResult?.code ?? (status === 403 ? "FORBIDDEN" : "UNAUTHORIZED"),
        },
        status,
      ),
    };
  }

  const resolvedTeamId =
    (typeof rawResult.teamId === "string" && rawResult.teamId.length > 0
      ? rawResult.teamId
      : teamId) || teamId;

  return {
    ok: true,
    userId: extractActorUserId(rawResult),
    teamId: resolvedTeamId,
  };
}

function handleError(err: unknown): Response {
  if (err instanceof WatermarkError) {
    return jsonResponse(
      {
        error: err.message,
        code: err.code,
        retryable: err.retryable,
        ...(err.correlationId ? { correlation_id: err.correlationId } : {}),
        ...(err.details ? { details: err.details } : {}),
      },
      err.httpStatus,
    );
  }
  return jsonResponse(
    {
      error: "Internal server error",
      code: "INTERNAL_ERROR",
    },
    500,
  );
}

async function parseJsonBody(
  request: Request,
): Promise<
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; response: Response }
> {
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        ok: false,
        response: jsonResponse(
          {
            error: "Request body must be a JSON object",
            code: "VALIDATION_ERROR",
          },
          400,
        ),
      };
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  } catch {
    return {
      ok: false,
      response: jsonResponse(
        { error: "Invalid JSON request body", code: "VALIDATION_ERROR" },
        400,
      ),
    };
  }
}

export async function handleGet(
  request: Request,
  handlerDeps?: DynamicWatermarkHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const teamId = url.searchParams.get("teamId")?.trim() ?? "";
    const policyId = url.searchParams.get("policyId")?.trim() ?? "";
    const documentId = url.searchParams.get("documentId")?.trim() ?? undefined;
    const statusParam = url.searchParams.get("status")?.trim() as
      | WatermarkPolicyStatus
      | undefined;
    const includeAudits = url.searchParams.get("includeAudits") === "true";

    const auth = await authenticateRequest({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      handlerDeps,
    });
    if (!auth.ok) {
      return auth.response;
    }

    if (!auth.teamId) {
      return jsonResponse(
        {
          error: "teamId query parameter is required",
          code: "VALIDATION_ERROR",
        },
        400,
      );
    }

    const service = getService(handlerDeps);
    if (policyId) {
      const policy = await service.getPolicy(auth.teamId, policyId);
      const audits = includeAudits
        ? await service.listRenderAudits(auth.teamId, policyId)
        : undefined;
      return jsonResponse(
        {
          policy,
          ...(audits !== undefined ? { audits } : {}),
          degradedModeActive: service.isTenantDegraded(auth.teamId),
        },
        200,
      );
    }

    const policies = await service.listPolicies(auth.teamId, {
      documentId,
      status: statusParam,
    });
    return jsonResponse(
      {
        policies,
        degradedModeActive: service.isTenantDegraded(auth.teamId),
      },
      200,
    );
  } catch (err) {
    return handleError(err);
  }
}

export async function handlePost(
  request: Request,
  handlerDeps?: DynamicWatermarkHandlerDeps,
): Promise<Response> {
  try {
    const parsed = await parseJsonBody(request);
    if (!parsed.ok) {
      return parsed.response;
    }
    const body = parsed.data;
    const url = new URL(request.url);
    const teamId =
      (typeof body.teamId === "string" ? body.teamId.trim() : "") ||
      (url.searchParams.get("teamId")?.trim() ?? "");

    const auth = await authenticateRequest({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      handlerDeps,
    });
    if (!auth.ok) {
      return auth.response;
    }

    if (!auth.teamId) {
      return jsonResponse(
        { error: "teamId is required", code: "VALIDATION_ERROR" },
        400,
      );
    }

    const service = getService(handlerDeps);
    const action =
      typeof body.action === "string"
        ? body.action.trim().toLowerCase()
        : "create";

    if (action === "render") {
      const policyId =
        typeof body.policyId === "string" ? body.policyId.trim() : "";
      const viewerIdentity =
        typeof body.viewerIdentity === "string"
          ? body.viewerIdentity.trim()
          : "";
      if (!policyId || !viewerIdentity) {
        return jsonResponse(
          {
            error: "policyId and viewerIdentity are required for render action",
            code: "VALIDATION_ERROR",
          },
          400,
        );
      }

      const rendered = await service.renderForensicWatermark({
        teamId: auth.teamId,
        policyId,
        viewerIdentity,
        sessionId:
          typeof body.sessionId === "string" ? body.sessionId : undefined,
        signals:
          body.signals && typeof body.signals === "object"
            ? (body.signals as FenceSignals)
            : undefined,
        correlationId:
          typeof body.correlationId === "string"
            ? body.correlationId
            : undefined,
      });

      return jsonResponse({ watermark: rendered }, 201);
    }

    if (action === "verify") {
      const policyId =
        typeof body.policyId === "string" ? body.policyId.trim() : "";
      const viewerHash =
        typeof body.viewerHash === "string" ? body.viewerHash.trim() : "";
      const encryptedForensicPayload =
        typeof body.encryptedForensicPayload === "string"
          ? body.encryptedForensicPayload.trim()
          : "";
      const forensicSignature =
        typeof body.forensicSignature === "string"
          ? body.forensicSignature.trim()
          : "";

      if (
        !policyId ||
        !viewerHash ||
        !encryptedForensicPayload ||
        !forensicSignature
      ) {
        return jsonResponse(
          {
            error:
              "policyId, viewerHash, encryptedForensicPayload, and forensicSignature are required for verify action",
            code: "VALIDATION_ERROR",
          },
          400,
        );
      }

      const verified = service.verifyRenderedWatermark({
        teamId: auth.teamId,
        policyId,
        viewerHash,
        encryptedForensicPayload,
        forensicSignature,
      });

      return jsonResponse(verified, 200);
    }

    const idempotencyKey =
      request.headers.get("idempotency-key")?.trim() ||
      (typeof body.idempotencyKey === "string"
        ? body.idempotencyKey.trim()
        : "");
    const documentId =
      typeof body.documentId === "string" ? body.documentId.trim() : "";
    const templateText =
      typeof body.templateText === "string" ? body.templateText.trim() : "";

    if (!idempotencyKey || !documentId || !templateText) {
      return jsonResponse(
        {
          error:
            "idempotencyKey (or Idempotency-Key header), documentId, and templateText are required",
          code: "VALIDATION_ERROR",
        },
        400,
      );
    }

    const created = await service.createPolicy({
      teamId: auth.teamId,
      idempotencyKey,
      documentId,
      templateText,
      opacity: typeof body.opacity === "number" ? body.opacity : undefined,
      rotationDeg:
        typeof body.rotationDeg === "number" ? body.rotationDeg : undefined,
      screenshotFenceEnabled:
        typeof body.screenshotFenceEnabled === "boolean"
          ? body.screenshotFenceEnabled
          : undefined,
      blurOnFocusLoss:
        typeof body.blurOnFocusLoss === "boolean"
          ? body.blurOnFocusLoss
          : undefined,
      status:
        typeof body.status === "string"
          ? (body.status as WatermarkPolicyStatus)
          : undefined,
      payloadJson:
        body.payloadJson && typeof body.payloadJson === "object"
          ? (body.payloadJson as Record<string, unknown>)
          : undefined,
      createdByUserId: auth.userId,
    });

    return jsonResponse(
      {
        policy: created.policy,
        idempotentReplay: created.idempotentReplay,
      },
      created.idempotentReplay ? 200 : 201,
    );
  } catch (err) {
    return handleError(err);
  }
}

export async function handlePatch(
  request: Request,
  handlerDeps?: DynamicWatermarkHandlerDeps,
): Promise<Response> {
  try {
    const parsed = await parseJsonBody(request);
    if (!parsed.ok) {
      return parsed.response;
    }
    const body = parsed.data;
    const url = new URL(request.url);
    const teamId =
      (typeof body.teamId === "string" ? body.teamId.trim() : "") ||
      (url.searchParams.get("teamId")?.trim() ?? "");

    const auth = await authenticateRequest({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      handlerDeps,
    });
    if (!auth.ok) {
      return auth.response;
    }

    const policyId =
      (typeof body.policyId === "string" ? body.policyId.trim() : "") ||
      (url.searchParams.get("policyId")?.trim() ?? "");
    const expectedVersion = body.expectedVersion;

    if (!auth.teamId || !policyId || typeof expectedVersion !== "number") {
      return jsonResponse(
        {
          error: "teamId, policyId, and numeric expectedVersion are required",
          code: "VALIDATION_ERROR",
        },
        400,
      );
    }

    const service = getService(handlerDeps);
    const policy = await service.updatePolicy({
      teamId: auth.teamId,
      policyId,
      expectedVersion,
      templateText:
        typeof body.templateText === "string" ? body.templateText : undefined,
      opacity: typeof body.opacity === "number" ? body.opacity : undefined,
      rotationDeg:
        typeof body.rotationDeg === "number" ? body.rotationDeg : undefined,
      screenshotFenceEnabled:
        typeof body.screenshotFenceEnabled === "boolean"
          ? body.screenshotFenceEnabled
          : undefined,
      blurOnFocusLoss:
        typeof body.blurOnFocusLoss === "boolean"
          ? body.blurOnFocusLoss
          : undefined,
      status:
        typeof body.status === "string"
          ? (body.status as WatermarkPolicyStatus)
          : undefined,
      payloadJson:
        body.payloadJson && typeof body.payloadJson === "object"
          ? (body.payloadJson as Record<string, unknown>)
          : undefined,
    });

    return jsonResponse({ policy }, 200);
  } catch (err) {
    return handleError(err);
  }
}

export async function handleDelete(
  request: Request,
  handlerDeps?: DynamicWatermarkHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    let teamId = url.searchParams.get("teamId")?.trim() ?? "";
    let policyId = url.searchParams.get("policyId")?.trim() ?? "";

    if (!teamId || !policyId) {
      const contentType = request.headers.get("content-type") ?? "";
      if (contentType.includes("application/json")) {
        const parsed = await parseJsonBody(request);
        if (parsed.ok) {
          if (!teamId && typeof parsed.data.teamId === "string") {
            teamId = parsed.data.teamId.trim();
          }
          if (!policyId && typeof parsed.data.policyId === "string") {
            policyId = parsed.data.policyId.trim();
          }
        }
      }
    }

    const auth = await authenticateRequest({
      request,
      teamId,
      allowedRoles: ["ADMIN"],
      handlerDeps,
    });
    if (!auth.ok) {
      return auth.response;
    }

    if (!auth.teamId || !policyId) {
      return jsonResponse(
        { error: "teamId and policyId are required", code: "VALIDATION_ERROR" },
        400,
      );
    }

    const service = getService(handlerDeps);
    const result = await service.deletePolicy(auth.teamId, policyId);
    return jsonResponse(result, 200);
  } catch (err) {
    return handleError(err);
  }
}
