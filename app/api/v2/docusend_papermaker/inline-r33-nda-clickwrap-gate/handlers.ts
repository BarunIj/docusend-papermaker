import { requireTeamAuth } from "@/lib/api/v2/docusend-auth";
import {
  NdaClickwrapError,
  NdaClickwrapService,
  PrismaNdaClickwrapRepository,
  type NdaPolicyStatus,
  type NdaRuleDag,
} from "../../../../../lib/nda-clickwrap/index.ts";

export type AllowedTeamRole = "ADMIN" | "MANAGER" | "MEMBER";

export interface AuthInvocationInput {
  request: Request;
  teamId: string;
  allowedRoles: AllowedTeamRole[];
  deps?: unknown;
}

export interface HandlerDeps {
  service?: NdaClickwrapService;
  authDeps?: unknown;
  authFn?: (input: AuthInvocationInput) => Promise<unknown>;
}

const NO_STORE_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
} as const;

let defaultServiceSingleton: NdaClickwrapService | null = null;

function getService(handlerDeps?: HandlerDeps): NdaClickwrapService {
  if (handlerDeps?.service) {
    return handlerDeps.service;
  }
  if (!defaultServiceSingleton) {
    defaultServiceSingleton = new NdaClickwrapService(
      new PrismaNdaClickwrapRepository(),
    );
  }
  return defaultServiceSingleton;
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: NO_STORE_HEADERS,
  });
}

function extractAuthOutcome(
  result: unknown,
): { ok: true; userId: string } | { ok: false; response: Response } {
  if (result instanceof Response) {
    const headers = new Headers(result.headers);
    headers.set("Cache-Control", "no-store");
    return {
      ok: false,
      response: new Response(result.body, {
        status: result.status,
        statusText: result.statusText,
        headers,
      }),
    };
  }

  if (!result || typeof result !== "object") {
    return {
      ok: false,
      response: jsonResponse(
        { error: "Unauthorized", code: "UNAUTHORIZED" },
        401,
      ),
    };
  }

  const obj = result as Record<string, unknown>;
  if (obj.ok === false || obj.authorized === false) {
    if (obj.response instanceof Response) {
      const headers = new Headers(obj.response.headers);
      headers.set("Cache-Control", "no-store");
      return {
        ok: false,
        response: new Response(obj.response.body, {
          status: obj.response.status,
          statusText: obj.response.statusText,
          headers,
        }),
      };
    }

    const status =
      typeof obj.status === "number"
        ? obj.status
        : typeof obj.httpStatus === "number"
          ? obj.httpStatus
          : 401;
    const message =
      typeof obj.error === "string"
        ? obj.error
        : status === 403
          ? "Forbidden"
          : "Unauthorized";

    return {
      ok: false,
      response: jsonResponse(
        { error: message, code: status === 403 ? "FORBIDDEN" : "UNAUTHORIZED" },
        status,
      ),
    };
  }

  const actor =
    obj.actor && typeof obj.actor === "object"
      ? (obj.actor as Record<string, unknown>)
      : null;
  const user =
    obj.user && typeof obj.user === "object"
      ? (obj.user as Record<string, unknown>)
      : null;

  const userId =
    (typeof obj.userId === "string" && obj.userId) ||
    (actor && typeof actor.userId === "string" && actor.userId) ||
    (actor && typeof actor.id === "string" && actor.id) ||
    (user && typeof user.id === "string" && user.id) ||
    "authenticated-user";

  return { ok: true, userId };
}

async function authenticateRequest(
  request: Request,
  teamId: string,
  allowedRoles: AllowedTeamRole[],
  handlerDeps?: HandlerDeps,
): Promise<{ ok: true; userId: string } | { ok: false; response: Response }> {
  try {
    const authRunner =
      handlerDeps?.authFn ??
      ((input: AuthInvocationInput) =>
        requireTeamAuth({
          request: input.request,
          teamId: input.teamId,
          allowedRoles: input.allowedRoles,
          deps: input.deps as never,
        }));

    const rawResult = await authRunner({
      request,
      teamId,
      allowedRoles,
      deps: handlerDeps?.authDeps,
    });

    return extractAuthOutcome(rawResult);
  } catch (error) {
    if (error instanceof NdaClickwrapError) {
      return {
        ok: false,
        response: jsonResponse(
          { error: error.message, code: error.code },
          error.httpStatus,
        ),
      };
    }
    const errObj = error as {
      status?: unknown;
      httpStatus?: unknown;
      message?: unknown;
    };
    const status =
      typeof errObj?.httpStatus === "number"
        ? errObj.httpStatus
        : typeof errObj?.status === "number"
          ? errObj.status
          : 401;
    const message =
      typeof errObj?.message === "string" ? errObj.message : "Unauthorized";
    return {
      ok: false,
      response: jsonResponse(
        { error: message, code: status === 403 ? "FORBIDDEN" : "UNAUTHORIZED" },
        status,
      ),
    };
  }
}

function handleError(error: unknown): Response {
  if (error instanceof NdaClickwrapError) {
    return jsonResponse(
      { error: error.message, code: error.code },
      error.httpStatus,
    );
  }
  const message =
    error instanceof Error ? error.message : "Internal server error";
  return jsonResponse({ error: message, code: "INTERNAL_ERROR" }, 500);
}

async function parseJsonBody(
  request: Request,
): Promise<Record<string, unknown> | null> {
  try {
    const parsed = (await request.json()) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

export async function handleGet(
  request: Request,
  handlerDeps?: HandlerDeps,
): Promise<Response> {
  const url = new URL(request.url);
  const teamId = url.searchParams.get("teamId")?.trim() ?? "";
  if (!teamId) {
    return jsonResponse(
      { error: "Query parameter teamId is required", code: "INVALID_INPUT" },
      400,
    );
  }

  const auth = await authenticateRequest(
    request,
    teamId,
    ["ADMIN", "MANAGER", "MEMBER"],
    handlerDeps,
  );
  if (!auth.ok) {
    return auth.response;
  }

  const service = getService(handlerDeps);
  const policyId = url.searchParams.get("policyId")?.trim() ?? "";
  const documentId = url.searchParams.get("documentId")?.trim() ?? undefined;
  const action = url.searchParams.get("action")?.trim() ?? "";

  try {
    if (policyId && action === "evaluate") {
      const signerEmail =
        url.searchParams.get("signerEmail")?.trim() ?? undefined;
      const signerEmailHash =
        url.searchParams.get("signerEmailHash")?.trim() ?? undefined;
      const evaluation = await service.evaluateGateAccess({
        teamId,
        policyId,
        signerEmail,
        signerEmailHash,
      });
      return jsonResponse({ evaluation }, 200);
    }

    if (policyId) {
      const policy = await service.getPolicy(teamId, policyId);
      const chainVerification = await service.verifyAuditChain(
        teamId,
        policyId,
      );
      const receiptCount = await service.countReceipts(teamId, policyId);
      return jsonResponse({ policy, chainVerification, receiptCount }, 200);
    }

    const policies = await service.listPolicies(teamId, documentId);
    return jsonResponse({ policies }, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePost(
  request: Request,
  handlerDeps?: HandlerDeps,
): Promise<Response> {
  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse(
      { error: "Request body must be a JSON object", code: "INVALID_INPUT" },
      400,
    );
  }

  const teamId = typeof body.teamId === "string" ? body.teamId.trim() : "";
  if (!teamId) {
    return jsonResponse(
      { error: "Field teamId is required", code: "INVALID_INPUT" },
      400,
    );
  }

  const auth = await authenticateRequest(
    request,
    teamId,
    ["ADMIN", "MANAGER"],
    handlerDeps,
  );
  if (!auth.ok) {
    return auth.response;
  }

  const service = getService(handlerDeps);

  try {
    if (body.action === "accept") {
      const policyId =
        typeof body.policyId === "string" ? body.policyId.trim() : "";
      const signerEmail =
        typeof body.signerEmail === "string" ? body.signerEmail : undefined;
      const signerEmailHash =
        typeof body.signerEmailHash === "string"
          ? body.signerEmailHash
          : undefined;
      const scrolledToBottom = Boolean(body.scrolledToBottom);

      const receipt = await service.recordAcceptance({
        teamId,
        policyId,
        signerEmail,
        signerEmailHash,
        scrolledToBottom,
      });
      return jsonResponse({ receipt }, 201);
    }

    const result = await service.createPolicy({
      teamId,
      idempotencyKey:
        typeof body.idempotencyKey === "string" ? body.idempotencyKey : "",
      documentId: typeof body.documentId === "string" ? body.documentId : "",
      ndaTitle: typeof body.ndaTitle === "string" ? body.ndaTitle : "",
      ndaBody: typeof body.ndaBody === "string" ? body.ndaBody : undefined,
      ndaBodySha256:
        typeof body.ndaBodySha256 === "string" ? body.ndaBodySha256 : undefined,
      ruleDag: body.ruleDag as NdaRuleDag,
      requireFullScroll:
        typeof body.requireFullScroll === "boolean"
          ? body.requireFullScroll
          : true,
      payloadJson:
        body.payloadJson &&
        typeof body.payloadJson === "object" &&
        !Array.isArray(body.payloadJson)
          ? (body.payloadJson as Record<string, unknown>)
          : {},
      createdByUserId: auth.userId,
    });

    return jsonResponse(
      {
        policy: result.policy,
        idempotentHit: result.idempotentHit,
        topologicalOrder: result.topologicalOrder,
      },
      result.idempotentHit ? 200 : 201,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePatch(
  request: Request,
  handlerDeps?: HandlerDeps,
): Promise<Response> {
  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse(
      { error: "Request body must be a JSON object", code: "INVALID_INPUT" },
      400,
    );
  }

  const teamId = typeof body.teamId === "string" ? body.teamId.trim() : "";
  if (!teamId) {
    return jsonResponse(
      { error: "Field teamId is required", code: "INVALID_INPUT" },
      400,
    );
  }

  const auth = await authenticateRequest(
    request,
    teamId,
    ["ADMIN", "MANAGER"],
    handlerDeps,
  );
  if (!auth.ok) {
    return auth.response;
  }

  const service = getService(handlerDeps);

  try {
    const updated = await service.updatePolicy({
      teamId,
      policyId: typeof body.policyId === "string" ? body.policyId.trim() : "",
      expectedVersion:
        typeof body.expectedVersion === "number" ? body.expectedVersion : -1,
      ndaTitle: typeof body.ndaTitle === "string" ? body.ndaTitle : undefined,
      ndaBody: typeof body.ndaBody === "string" ? body.ndaBody : undefined,
      ndaBodySha256:
        typeof body.ndaBodySha256 === "string" ? body.ndaBodySha256 : undefined,
      ruleDag: body.ruleDag ? (body.ruleDag as NdaRuleDag) : undefined,
      requireFullScroll:
        typeof body.requireFullScroll === "boolean"
          ? body.requireFullScroll
          : undefined,
      status:
        typeof body.status === "string"
          ? (body.status as NdaPolicyStatus)
          : undefined,
      payloadJson:
        body.payloadJson &&
        typeof body.payloadJson === "object" &&
        !Array.isArray(body.payloadJson)
          ? (body.payloadJson as Record<string, unknown>)
          : undefined,
    });

    return jsonResponse({ policy: updated }, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDelete(
  request: Request,
  handlerDeps?: HandlerDeps,
): Promise<Response> {
  const url = new URL(request.url);
  let teamId = url.searchParams.get("teamId")?.trim() ?? "";
  let policyId = url.searchParams.get("policyId")?.trim() ?? "";
  let expectedVersion: number | undefined;

  const versionParam = url.searchParams.get("expectedVersion");
  if (versionParam !== null && versionParam.trim().length > 0) {
    const parsed = Number(versionParam);
    if (Number.isInteger(parsed)) {
      expectedVersion = parsed;
    }
  }

  if (!teamId || !policyId) {
    const body = await parseJsonBody(request);
    if (body) {
      if (!teamId && typeof body.teamId === "string") {
        teamId = body.teamId.trim();
      }
      if (!policyId && typeof body.policyId === "string") {
        policyId = body.policyId.trim();
      }
      if (
        expectedVersion === undefined &&
        typeof body.expectedVersion === "number"
      ) {
        expectedVersion = body.expectedVersion;
      }
    }
  }

  if (!teamId || !policyId) {
    return jsonResponse(
      { error: "teamId and policyId are required", code: "INVALID_INPUT" },
      400,
    );
  }

  const auth = await authenticateRequest(
    request,
    teamId,
    ["ADMIN"],
    handlerDeps,
  );
  if (!auth.ok) {
    return auth.response;
  }

  const service = getService(handlerDeps);

  try {
    const result = await service.revokePolicy(
      teamId,
      policyId,
      expectedVersion,
    );
    return jsonResponse(result, 200);
  } catch (error) {
    return handleError(error);
  }
}
