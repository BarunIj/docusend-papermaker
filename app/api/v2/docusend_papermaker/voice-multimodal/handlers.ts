import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  createAudioMediaSessionSchema,
  deleteAudioMediaSessionSchema,
  listAudioMediaSessionsQuerySchema,
  updateAudioMediaSessionSchema,
  VOICE_MULTIMODAL_FEATURE_ID,
  VoiceMultimodalService,
  VoiceMultimodalServiceError,
} from "@/lib/voice-multimodal";

export interface VoiceMultimodalHandlerDeps {
  service?: VoiceMultimodalService;
  authDeps?: Partial<AuthDependencies>;
}

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  const headers: Record<string, string> = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-feature-id": VOICE_MULTIMODAL_FEATURE_ID,
    ...(extraHeaders ?? {}),
  };
  return new Response(JSON.stringify(body), { status, headers });
}

function handleError(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      {
        featureId: VOICE_MULTIMODAL_FEATURE_ID,
        error: error.code,
        message: error.message,
      },
      error.httpStatus,
    );
  }
  if (error instanceof VoiceMultimodalServiceError) {
    return jsonResponse(
      {
        featureId: VOICE_MULTIMODAL_FEATURE_ID,
        error: error.code,
        message: error.message,
      },
      error.httpStatus,
      error.retryAfterSec !== undefined
        ? { "retry-after": String(error.retryAfterSec) }
        : undefined,
    );
  }
  if (error instanceof EnvConfigError) {
    return jsonResponse(
      {
        featureId: VOICE_MULTIMODAL_FEATURE_ID,
        error: error.code,
        message: error.message,
      },
      error.httpStatus,
    );
  }
  return jsonResponse(
    {
      featureId: VOICE_MULTIMODAL_FEATURE_ID,
      error: "INTERNAL_ERROR",
      message: "Unexpected error processing voice multimodal request.",
    },
    500,
  );
}

async function parseJsonBody(
  request: Request,
): Promise<{ ok: true; data: unknown } | { ok: false; response: Response }> {
  try {
    const data = await request.json();
    return { ok: true, data };
  } catch {
    return {
      ok: false,
      response: jsonResponse(
        {
          featureId: VOICE_MULTIMODAL_FEATURE_ID,
          error: "INVALID_JSON",
          message: "Request body must be valid JSON.",
        },
        400,
      ),
    };
  }
}

export function createVoiceMultimodalHandlers(
  deps: VoiceMultimodalHandlerDeps = {},
) {
  const service = deps.service ?? new VoiceMultimodalService();
  const authDeps = deps.authDeps;

  async function GET(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      const rawQuery = {
        teamId: url.searchParams.get("teamId") ?? "",
        locale: url.searchParams.get("locale") ?? undefined,
        status: url.searchParams.get("status") ?? undefined,
        limit: url.searchParams.get("limit") ?? undefined,
        offset: url.searchParams.get("offset") ?? undefined,
      };

      const parsed = listAudioMediaSessionsQuerySchema.safeParse(rawQuery);
      if (!parsed.success) {
        return jsonResponse(
          {
            featureId: VOICE_MULTIMODAL_FEATURE_ID,
            error: "VALIDATION_ERROR",
            message: "Invalid query parameters.",
            issues: parsed.error.issues,
          },
          400,
        );
      }

      await requireTeamAuth({
        request,
        teamId: parsed.data.teamId,
        allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
        deps: authDeps,
      });

      const result = await service.listSessions(parsed.data);
      return jsonResponse(
        {
          featureId: VOICE_MULTIMODAL_FEATURE_ID,
          sessions: result.sessions,
          slaThresholdMs: result.slaThresholdMs,
        },
        200,
      );
    } catch (error) {
      return handleError(error);
    }
  }

  async function POST(request: Request): Promise<Response> {
    try {
      const bodyResult = await parseJsonBody(request);
      if (!bodyResult.ok) {
        return bodyResult.response;
      }

      const parsed = createAudioMediaSessionSchema.safeParse(bodyResult.data);
      if (!parsed.success) {
        return jsonResponse(
          {
            featureId: VOICE_MULTIMODAL_FEATURE_ID,
            error: "VALIDATION_ERROR",
            message: "Invalid request payload.",
            issues: parsed.error.issues,
          },
          400,
        );
      }

      const auth = await requireTeamAuth({
        request,
        teamId: parsed.data.teamId,
        allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
        deps: authDeps,
      });

      const result = await service.createSession({
        ...parsed.data,
        createdByUserId: auth.userId,
      });

      return jsonResponse(
        {
          featureId: VOICE_MULTIMODAL_FEATURE_ID,
          session: result.session,
          idempotentReplay: result.idempotentReplay,
          sla: result.sla,
          vad: result.vad,
          event: result.event,
        },
        result.idempotentReplay ? 200 : 201,
      );
    } catch (error) {
      return handleError(error);
    }
  }

  async function PATCH(request: Request): Promise<Response> {
    try {
      const bodyResult = await parseJsonBody(request);
      if (!bodyResult.ok) {
        return bodyResult.response;
      }

      const parsed = updateAudioMediaSessionSchema.safeParse(bodyResult.data);
      if (!parsed.success) {
        return jsonResponse(
          {
            featureId: VOICE_MULTIMODAL_FEATURE_ID,
            error: "VALIDATION_ERROR",
            message: "Invalid update payload.",
            issues: parsed.error.issues,
          },
          400,
        );
      }

      const auth = await requireTeamAuth({
        request,
        teamId: parsed.data.teamId,
        allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
        deps: authDeps,
      });

      const result = await service.updateSession({
        teamId: parsed.data.teamId,
        id: parsed.data.id,
        expectedVersion: parsed.data.version,
        locale: parsed.data.locale,
        voiceProfile: parsed.data.voiceProfile,
        codec: parsed.data.codec,
        ttfaMs: parsed.data.ttfaMs,
        vadEnabled: parsed.data.vadEnabled,
        status: parsed.data.status,
        payloadJson: parsed.data.payloadJson,
        actorUserId: auth.userId,
      });

      return jsonResponse(
        {
          featureId: VOICE_MULTIMODAL_FEATURE_ID,
          session: result.session,
          sla: result.sla,
          vad: result.vad,
          event: result.event,
        },
        200,
      );
    } catch (error) {
      return handleError(error);
    }
  }

  async function DELETE(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      let candidate: unknown = {
        teamId: url.searchParams.get("teamId") ?? "",
        id: url.searchParams.get("id") ?? "",
      };

      if (
        !url.searchParams.get("teamId") &&
        !url.searchParams.get("id") &&
        request.headers.get("content-type")?.includes("application/json")
      ) {
        const bodyResult = await parseJsonBody(request);
        if (!bodyResult.ok) {
          return bodyResult.response;
        }
        candidate = bodyResult.data;
      }

      const parsed = deleteAudioMediaSessionSchema.safeParse(candidate);
      if (!parsed.success) {
        return jsonResponse(
          {
            featureId: VOICE_MULTIMODAL_FEATURE_ID,
            error: "VALIDATION_ERROR",
            message: "Invalid delete parameters.",
            issues: parsed.error.issues,
          },
          400,
        );
      }

      const auth = await requireTeamAuth({
        request,
        teamId: parsed.data.teamId,
        allowedRoles: ["ADMIN", "MANAGER"],
        deps: authDeps,
      });

      const result = await service.deleteSession(
        parsed.data.teamId,
        parsed.data.id,
        auth.userId,
      );

      return jsonResponse(
        {
          featureId: VOICE_MULTIMODAL_FEATURE_ID,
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

  return { GET, POST, PATCH, DELETE };
}
