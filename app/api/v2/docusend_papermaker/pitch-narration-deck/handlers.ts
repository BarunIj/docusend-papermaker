import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  createPitchNarrationDeckSchema,
  createPitchNarrationDeckService,
  deletePitchNarrationDeckSchema,
  listPitchNarrationDeckQuerySchema,
  PITCH_NARRATION_FEATURE_ID,
  PitchNarrationDeckError,
  PitchNarrationDeckService,
  resolveActiveSlide,
  updatePitchNarrationDeckSchema,
} from "@/lib/pitch-narration-deck";

export interface PitchNarrationDeckHandlerDeps {
  service?: PitchNarrationDeckService;
  authDeps?: Partial<AuthDependencies>;
}

const DEFAULT_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
} as const;

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...DEFAULT_HEADERS,
      ...(extraHeaders ?? {}),
    },
  });
}

function handleError(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      { error: error.code, message: error.message },
      error.httpStatus,
    );
  }
  if (error instanceof PitchNarrationDeckError) {
    const extraHeaders: Record<string, string> = {};
    if (error.retryAfterSec !== undefined) {
      extraHeaders["retry-after"] = String(error.retryAfterSec);
    }
    return jsonResponse(
      { error: error.code, message: error.message },
      error.httpStatus,
      extraHeaders,
    );
  }
  if (error instanceof EnvConfigError) {
    return jsonResponse(
      { error: error.code, message: error.message },
      error.httpStatus,
    );
  }
  return jsonResponse(
    {
      error: "INTERNAL_ERROR",
      message: "An unexpected error occurred.",
    },
    500,
  );
}

async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new PitchNarrationDeckError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
}

export function createPitchNarrationDeckHandlers(
  deps: PitchNarrationDeckHandlerDeps = {},
) {
  const service = deps.service ?? createPitchNarrationDeckService();
  const authDeps = deps.authDeps;

  return {
    async GET(request: Request): Promise<Response> {
      try {
        const url = new URL(request.url);
        const parsedQuery = listPitchNarrationDeckQuerySchema.safeParse({
          teamId: url.searchParams.get("teamId") ?? "",
          documentId: url.searchParams.get("documentId") ?? undefined,
          id: url.searchParams.get("id") ?? undefined,
          positionSeconds: url.searchParams.get("positionSeconds") ?? undefined,
        });
        if (!parsedQuery.success) {
          return jsonResponse(
            {
              error: "VALIDATION_ERROR",
              message: "Invalid query parameters.",
              issues: parsedQuery.error.issues,
            },
            400,
          );
        }

        const { teamId, documentId, id, positionSeconds } = parsedQuery.data;
        await requireTeamAuth({
          request,
          teamId,
          allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
          deps: authDeps,
        });

        if (id) {
          const deck = await service.getById(teamId, id);
          const activeSlide =
            positionSeconds !== undefined
              ? resolveActiveSlide(deck.chapters, positionSeconds)
              : undefined;
          return jsonResponse(
            {
              featureId: PITCH_NARRATION_FEATURE_ID,
              deck,
              ...(activeSlide !== undefined ? { activeSlide } : {}),
            },
            200,
          );
        }

        const decks = await service.list(teamId, documentId);
        return jsonResponse(
          {
            featureId: PITCH_NARRATION_FEATURE_ID,
            items: decks,
            count: decks.length,
          },
          200,
        );
      } catch (error) {
        return handleError(error);
      }
    },

    async POST(request: Request): Promise<Response> {
      try {
        const rawBody = await readJsonBody(request);
        const parsed = createPitchNarrationDeckSchema.safeParse(rawBody);
        if (!parsed.success) {
          return jsonResponse(
            {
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

        const result = await service.create(parsed.data, auth.userId);
        return jsonResponse(
          {
            featureId: PITCH_NARRATION_FEATURE_ID,
            deck: result.deck,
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
        const rawBody = await readJsonBody(request);
        const parsed = updatePitchNarrationDeckSchema.safeParse(rawBody);
        if (!parsed.success) {
          return jsonResponse(
            {
              error: "VALIDATION_ERROR",
              message: "Invalid update payload.",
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

        const result = await service.update(parsed.data);
        return jsonResponse(
          {
            featureId: PITCH_NARRATION_FEATURE_ID,
            deck: result.deck,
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
        let teamId = url.searchParams.get("teamId") ?? "";
        let id = url.searchParams.get("id") ?? "";

        if (!teamId || !id) {
          const contentType = request.headers.get("content-type") ?? "";
          if (contentType.toLowerCase().includes("application/json")) {
            const rawBody = (await readJsonBody(request)) as Record<
              string,
              unknown
            >;
            if (!teamId && typeof rawBody?.teamId === "string") {
              teamId = rawBody.teamId;
            }
            if (!id && typeof rawBody?.id === "string") {
              id = rawBody.id;
            }
          }
        }

        const parsed = deletePitchNarrationDeckSchema.safeParse({ teamId, id });
        if (!parsed.success) {
          return jsonResponse(
            {
              error: "VALIDATION_ERROR",
              message: "Valid teamId and id are required to delete.",
              issues: parsed.error.issues,
            },
            400,
          );
        }

        await requireTeamAuth({
          request,
          teamId: parsed.data.teamId,
          allowedRoles: ["ADMIN", "MANAGER"],
          deps: authDeps,
        });

        const result = await service.delete(parsed.data);
        return jsonResponse(
          {
            featureId: PITCH_NARRATION_FEATURE_ID,
            deleted: result.deleted,
            id: result.id,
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
