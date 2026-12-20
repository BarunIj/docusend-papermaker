import { z } from "zod";
import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
  type TeamMemberRole,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  createDefaultNdaRoomUnlockService,
  NdaRoomUnlockError,
  type NdaRoomUnlockService,
} from "@/lib/nda-room-unlock";

const complianceStandardSchema = z.enum([
  "ESIGN_EIDAS",
  "ESIGN",
  "EIDAS_AES",
  "EIDAS_QES",
]);

const redlineSeveritySchema = z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]);

const redlineFindingInputSchema = z.object({
  ruleId: z.string().trim().min(1).max(64),
  clause: z.string().trim().min(1).max(160),
  severity: redlineSeveritySchema,
  summary: z.string().trim().min(1).max(500),
});

const getQuerySchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  gateId: z.string().trim().min(1).max(128).optional(),
  dataroomId: z.string().trim().min(1).max(128).optional(),
  status: z.enum(["PENDING_QUORUM", "UNLOCKED", "REVOKED"]).optional(),
  includeEvents: z.enum(["true", "false"]).optional(),
});

const postCreateGateSchema = z.object({
  action: z.literal("create").optional(),
  teamId: z.string().trim().min(1).max(128),
  dataroomId: z.string().trim().min(1).max(128),
  ndaTemplateHash: z.string().trim().min(1).max(2048),
  requiredQuorum: z.number().int().min(1).max(50).default(1),
  complianceStandard: complianceStandardSchema.optional(),
  redlineFindings: z.array(redlineFindingInputSchema).max(50).optional(),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
});

const postSignGateSchema = z.object({
  action: z.literal("sign"),
  teamId: z.string().trim().min(1).max(128),
  gateId: z.string().trim().min(1).max(128),
  expectedVersion: z.number().int().min(1),
  signerEmail: z.string().trim().email().max(254),
  signerFullName: z.string().trim().min(1).max(200),
  clickwrapAccepted: z.boolean(),
  ipAddress: z.string().trim().max(128).optional(),
  userAgent: z.string().trim().max(512).optional(),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
});

const postBodySchema = z.union([postSignGateSchema, postCreateGateSchema]);

const patchBodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("sign"),
    teamId: z.string().trim().min(1).max(128),
    gateId: z.string().trim().min(1).max(128),
    expectedVersion: z.number().int().min(1),
    signerEmail: z.string().trim().email().max(254),
    signerFullName: z.string().trim().min(1).max(200),
    clickwrapAccepted: z.boolean(),
    ipAddress: z.string().trim().max(128).optional(),
    userAgent: z.string().trim().max(512).optional(),
    idempotencyKey: z.string().trim().min(1).max(128).optional(),
  }),
  z.object({
    action: z.literal("add_redline"),
    teamId: z.string().trim().min(1).max(128),
    gateId: z.string().trim().min(1).max(128),
    expectedVersion: z.number().int().min(1),
    redlineFinding: redlineFindingInputSchema,
    idempotencyKey: z.string().trim().min(1).max(128).optional(),
  }),
  z.object({
    action: z.literal("revoke"),
    teamId: z.string().trim().min(1).max(128),
    gateId: z.string().trim().min(1).max(128),
    expectedVersion: z.number().int().min(1),
    reason: z.string().trim().max(500).optional(),
    idempotencyKey: z.string().trim().min(1).max(128).optional(),
  }),
  z.object({
    action: z.literal("update"),
    teamId: z.string().trim().min(1).max(128),
    gateId: z.string().trim().min(1).max(128),
    expectedVersion: z.number().int().min(1),
    requiredQuorum: z.number().int().min(1).max(50).optional(),
    complianceStandard: complianceStandardSchema.optional(),
    idempotencyKey: z.string().trim().min(1).max(128).optional(),
  }),
]);

const deleteSchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  gateId: z.string().trim().min(1).max(128),
});

export interface NdaRoomUnlockHandlerDeps {
  getService?: () => NdaRoomUnlockService;
  authDeps?: Partial<AuthDependencies>;
  allowedRoles?: TeamMemberRole[];
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function mapErrorResponse(err: unknown): Response {
  if (err instanceof AuthGuardError) {
    return jsonResponse({ error: err.message, code: err.code }, err.httpStatus);
  }
  if (err instanceof EnvConfigError) {
    return jsonResponse({ error: err.message, code: err.code }, err.httpStatus);
  }
  if (err instanceof NdaRoomUnlockError) {
    return jsonResponse({ error: err.message, code: err.code }, err.httpStatus);
  }
  if (err instanceof z.ZodError) {
    return jsonResponse(
      {
        error: "Validation failed.",
        code: "VALIDATION_ERROR",
        issues: err.issues.map((i) => ({
          path: i.path.join("."),
          message: i.message,
        })),
      },
      400,
    );
  }
  return jsonResponse(
    {
      error: "Internal server error.",
      code: "INTERNAL_ERROR",
    },
    500,
  );
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new NdaRoomUnlockError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
}

export function createNdaRoomUnlockHandlers(
  deps: NdaRoomUnlockHandlerDeps = {},
) {
  const getService = deps.getService ?? createDefaultNdaRoomUnlockService;

  async function GET(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      const rawQuery = Object.fromEntries(url.searchParams.entries());
      const query = getQuerySchema.parse(rawQuery);

      await requireTeamAuth({
        request,
        teamId: query.teamId,
        allowedRoles: deps.allowedRoles,
        deps: deps.authDeps,
      });

      const service = getService();
      if (query.gateId) {
        const gate = await service.getGate(query.teamId, query.gateId);
        const events =
          query.includeEvents === "true"
            ? await service.listUsageEvents(query.teamId, query.gateId)
            : undefined;
        return jsonResponse(
          {
            gate,
            ...(events ? { usageEvents: events } : {}),
            degraded: service.isDegraded(query.teamId),
          },
          200,
        );
      }

      const { gates, degraded } = await service.listGates(query.teamId, {
        dataroomId: query.dataroomId,
        status: query.status,
      });
      const events =
        query.includeEvents === "true"
          ? await service.listUsageEvents(query.teamId)
          : undefined;
      return jsonResponse(
        {
          gates,
          ...(events ? { usageEvents: events } : {}),
          degraded,
        },
        200,
      );
    } catch (err) {
      return mapErrorResponse(err);
    }
  }

  async function POST(request: Request): Promise<Response> {
    try {
      const rawBody = await parseJsonBody(request);
      const body = postBodySchema.parse(rawBody);

      const auth = await requireTeamAuth({
        request,
        teamId: body.teamId,
        allowedRoles: deps.allowedRoles,
        deps: deps.authDeps,
      });

      const headerIdempotencyKey =
        request.headers.get("idempotency-key")?.trim() || undefined;
      const service = getService();

      if (body.action === "sign") {
        const result = await service.signGate({
          teamId: auth.teamId,
          actorId: auth.userId,
          gateId: body.gateId,
          expectedVersion: body.expectedVersion,
          signerEmail: body.signerEmail,
          signerFullName: body.signerFullName,
          clickwrapAccepted: body.clickwrapAccepted,
          ipAddress: body.ipAddress,
          userAgent: body.userAgent,
          idempotencyKey: body.idempotencyKey ?? headerIdempotencyKey,
        });
        return jsonResponse(result, 200);
      }

      const result = await service.createGate({
        teamId: auth.teamId,
        actorId: auth.userId,
        dataroomId: body.dataroomId,
        ndaTemplateHash: body.ndaTemplateHash,
        requiredQuorum: body.requiredQuorum,
        complianceStandard: body.complianceStandard,
        redlineFindings: body.redlineFindings,
        idempotencyKey: body.idempotencyKey ?? headerIdempotencyKey,
      });
      return jsonResponse(result, result.deduplicated ? 200 : 201);
    } catch (err) {
      return mapErrorResponse(err);
    }
  }

  async function PATCH(request: Request): Promise<Response> {
    try {
      const rawBody = await parseJsonBody(request);
      const body = patchBodySchema.parse(rawBody);

      const auth = await requireTeamAuth({
        request,
        teamId: body.teamId,
        allowedRoles: deps.allowedRoles,
        deps: deps.authDeps,
      });

      const headerIdempotencyKey =
        request.headers.get("idempotency-key")?.trim() || undefined;
      const service = getService();

      if (body.action === "sign") {
        const result = await service.signGate({
          teamId: auth.teamId,
          actorId: auth.userId,
          gateId: body.gateId,
          expectedVersion: body.expectedVersion,
          signerEmail: body.signerEmail,
          signerFullName: body.signerFullName,
          clickwrapAccepted: body.clickwrapAccepted,
          ipAddress: body.ipAddress,
          userAgent: body.userAgent,
          idempotencyKey: body.idempotencyKey ?? headerIdempotencyKey,
        });
        return jsonResponse(result, 200);
      }

      const result = await service.updateGate({
        teamId: auth.teamId,
        actorId: auth.userId,
        gateId: body.gateId,
        expectedVersion: body.expectedVersion,
        action: body.action,
        requiredQuorum:
          body.action === "update" ? body.requiredQuorum : undefined,
        complianceStandard:
          body.action === "update" ? body.complianceStandard : undefined,
        redlineFinding:
          body.action === "add_redline" ? body.redlineFinding : undefined,
        reason: body.action === "revoke" ? body.reason : undefined,
        idempotencyKey: body.idempotencyKey ?? headerIdempotencyKey,
      });
      return jsonResponse(result, 200);
    } catch (err) {
      return mapErrorResponse(err);
    }
  }

  async function DELETE(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      let rawInput: Record<string, unknown> = Object.fromEntries(
        url.searchParams.entries(),
      );
      if (!rawInput.teamId || !rawInput.gateId) {
        const text = await request.text();
        if (text.trim()) {
          try {
            const parsed = JSON.parse(text);
            if (parsed && typeof parsed === "object") {
              rawInput = {
                ...rawInput,
                ...(parsed as Record<string, unknown>),
              };
            }
          } catch {
            throw new NdaRoomUnlockError(
              400,
              "INVALID_JSON",
              "Request body must be valid JSON.",
            );
          }
        }
      }
      const input = deleteSchema.parse(rawInput);

      const auth = await requireTeamAuth({
        request,
        teamId: input.teamId,
        allowedRoles: deps.allowedRoles,
        deps: deps.authDeps,
      });

      const service = getService();
      const deleted = await service.deleteGate(auth.teamId, input.gateId);
      return jsonResponse({ deleted, gateId: input.gateId }, 200);
    } catch (err) {
      return mapErrorResponse(err);
    }
  }

  return { GET, POST, PATCH, DELETE };
}
