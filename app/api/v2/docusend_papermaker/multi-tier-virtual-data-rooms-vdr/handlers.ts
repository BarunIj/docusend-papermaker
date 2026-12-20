import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
  type TeamMemberRole,
} from "@/lib/api/v2/docusend-auth";
import {
  MultiTierVdrService,
  VdrError,
  type VdrJsonObject,
  type VdrRoomStatus,
  type VdrTierLevel,
  type VdrVectorClock,
} from "@/lib/multi-tier-vdr";

export interface VdrHandlerDeps {
  service?: MultiTierVdrService;
  authDeps?: Partial<AuthDependencies>;
}

let defaultService: MultiTierVdrService | null = null;

function getDefaultService(): MultiTierVdrService {
  if (!defaultService) {
    defaultService = new MultiTierVdrService();
  }
  return defaultService;
}

const READ_ROLES: TeamMemberRole[] = ["ADMIN", "MANAGER", "MEMBER"];
const WRITE_ROLES: TeamMemberRole[] = ["ADMIN", "MANAGER"];
const DELETE_ROLES: TeamMemberRole[] = ["ADMIN"];

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

function handleError(error: unknown): Response {
  if (error instanceof EnvConfigError) {
    return jsonResponse({ error: error.message, code: error.code }, 500);
  }
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      {
        error: error.message,
        code: error.code,
      },
      error.httpStatus,
    );
  }
  if (error instanceof VdrError) {
    if (error.degradedFallback) {
      return jsonResponse(error.degradedFallback, error.httpStatus);
    }
    return jsonResponse(
      {
        error: error.message,
        code: error.code,
      },
      error.httpStatus,
    );
  }
  return jsonResponse(
    {
      error: "Internal server error while processing multi-tier VDR request.",
      code: "INTERNAL_ERROR",
    },
    500,
  );
}

async function parseJsonBody(
  request: Request,
): Promise<Record<string, unknown>> {
  const raw = await request.text();
  if (!raw.trim()) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new VdrError(
        400,
        "INVALID_JSON_OBJECT",
        "Request body must be a JSON object.",
      );
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof VdrError) {
      throw err;
    }
    throw new VdrError(400, "INVALID_JSON", "Request body is not valid JSON.");
  }
}

function resolveTeamId(url: URL, body?: Record<string, unknown>): string {
  const queryTeamId = url.searchParams.get("teamId");
  if (queryTeamId && queryTeamId.trim().length > 0) {
    return queryTeamId.trim();
  }
  if (
    body &&
    typeof body.teamId === "string" &&
    body.teamId.trim().length > 0
  ) {
    return body.teamId.trim();
  }
  return "";
}

function asOptionalJsonObject(value: unknown): VdrJsonObject | undefined {
  if (value === undefined) return undefined;
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as VdrJsonObject;
  }
  throw new VdrError(
    400,
    "INVALID_PAYLOAD",
    "payload must be a plain JSON object.",
  );
}

function asOptionalVectorClock(value: unknown): VdrVectorClock | undefined {
  if (value === undefined) return undefined;
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const out: VdrVectorClock = {};
    for (const [key, entry] of Object.entries(
      value as Record<string, unknown>,
    )) {
      if (typeof entry !== "number" || !Number.isFinite(entry) || entry < 0) {
        throw new VdrError(
          400,
          "INVALID_VECTOR_CLOCK",
          `Vector clock entry for "${key}" must be a non-negative number.`,
        );
      }
      out[key] = Math.floor(entry);
    }
    return out;
  }
  throw new VdrError(
    400,
    "INVALID_VECTOR_CLOCK",
    "vectorClock must be a plain JSON object.",
  );
}

export async function handleGet(
  request: Request,
  handlerDeps?: VdrHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const teamId = resolveTeamId(url);
    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: READ_ROLES,
      deps: handlerDeps?.authDeps,
    });

    const service = handlerDeps?.service ?? getDefaultService();
    const roomId = url.searchParams.get("roomId")?.trim();

    if (roomId) {
      const room = await service.getRoom(auth.teamId, roomId);
      const includeDeltas = url.searchParams.get("includeDeltas") === "true";
      if (includeDeltas) {
        const deltas = await service.listDeltas(auth.teamId, roomId, {
          includeCompacted: url.searchParams.get("includeCompacted") === "true",
        });
        return jsonResponse({ room, deltas }, 200);
      }
      return jsonResponse({ room }, 200);
    }

    const statusParam = url.searchParams.get("status")?.trim();
    const tierParam = url.searchParams.get("tierLevel")?.trim();
    const rooms = await service.listRooms({
      teamId: auth.teamId,
      status: statusParam ? (statusParam as VdrRoomStatus) : undefined,
      tierLevel: tierParam ? (tierParam as VdrTierLevel) : undefined,
    });

    return jsonResponse({ rooms, count: rooms.length }, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePost(
  request: Request,
  handlerDeps?: VdrHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const body = await parseJsonBody(request);
    const teamId = resolveTeamId(url, body);

    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: WRITE_ROLES,
      deps: handlerDeps?.authDeps,
    });

    const service = handlerDeps?.service ?? getDefaultService();
    const action =
      typeof body.action === "string"
        ? body.action.trim().toLowerCase()
        : "create";

    if (action === "compact") {
      const roomId = typeof body.roomId === "string" ? body.roomId.trim() : "";
      const result = await service.compactDeltas({
        teamId: auth.teamId,
        roomId,
        actorNodeId:
          typeof body.actorNodeId === "string" && body.actorNodeId.trim()
            ? body.actorNodeId.trim()
            : auth.userId,
      });
      return jsonResponse(result, 200);
    }

    if (action === "delta") {
      const roomId = typeof body.roomId === "string" ? body.roomId.trim() : "";
      const delta = asOptionalJsonObject(body.delta);
      if (!delta) {
        throw new VdrError(400, "MISSING_DELTA", "delta object is required.");
      }
      const result = await service.appendDelta({
        teamId: auth.teamId,
        roomId,
        expectedVersion:
          typeof body.expectedVersion === "number"
            ? body.expectedVersion
            : undefined,
        actorNodeId:
          typeof body.actorNodeId === "string" && body.actorNodeId.trim()
            ? body.actorNodeId.trim()
            : auth.userId,
        delta,
        incomingLamportClock:
          typeof body.incomingLamportClock === "number"
            ? body.incomingLamportClock
            : undefined,
        incomingVectorClock: asOptionalVectorClock(body.incomingVectorClock),
      });
      return jsonResponse(result, 201);
    }

    const headerIdempotencyKey = request.headers.get("idempotency-key")?.trim();
    const bodyIdempotencyKey =
      typeof body.idempotencyKey === "string" ? body.idempotencyKey.trim() : "";
    const idempotencyKey = headerIdempotencyKey || bodyIdempotencyKey;

    const name = typeof body.name === "string" ? body.name : "";
    const tierLevel =
      typeof body.tierLevel === "string"
        ? (body.tierLevel as VdrTierLevel)
        : ("TIER_1" as VdrTierLevel);
    const payload = asOptionalJsonObject(body.payload);

    const created = await service.createRoom({
      teamId: auth.teamId,
      idempotencyKey,
      name,
      tierLevel,
      payload,
      createdByUserId: auth.userId,
      actorNodeId:
        typeof body.actorNodeId === "string" && body.actorNodeId.trim()
          ? body.actorNodeId.trim()
          : auth.userId,
    });

    return jsonResponse(created, created.idempotentReplay ? 200 : 201);
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePatch(
  request: Request,
  handlerDeps?: VdrHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const body = await parseJsonBody(request);
    const teamId = resolveTeamId(url, body);

    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: WRITE_ROLES,
      deps: handlerDeps?.authDeps,
    });

    const service = handlerDeps?.service ?? getDefaultService();
    const roomId =
      typeof body.roomId === "string"
        ? body.roomId.trim()
        : (url.searchParams.get("roomId")?.trim() ?? "");

    if (!roomId) {
      throw new VdrError(400, "MISSING_ROOM_ID", "roomId is required.");
    }
    if (typeof body.expectedVersion !== "number") {
      throw new VdrError(
        400,
        "MISSING_EXPECTED_VERSION",
        "expectedVersion is required for optimistic locking.",
      );
    }

    const updated = await service.updateRoom({
      teamId: auth.teamId,
      roomId,
      expectedVersion: body.expectedVersion,
      name: typeof body.name === "string" ? body.name : undefined,
      tierLevel:
        typeof body.tierLevel === "string"
          ? (body.tierLevel as VdrTierLevel)
          : undefined,
      status:
        typeof body.status === "string"
          ? (body.status as VdrRoomStatus)
          : undefined,
      payload: asOptionalJsonObject(body.payload),
      actorUserId: auth.userId,
      actorNodeId:
        typeof body.actorNodeId === "string" && body.actorNodeId.trim()
          ? body.actorNodeId.trim()
          : auth.userId,
    });

    return jsonResponse({ room: updated }, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDelete(
  request: Request,
  handlerDeps?: VdrHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const body = await parseJsonBody(request);
    const teamId = resolveTeamId(url, body);

    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: DELETE_ROLES,
      deps: handlerDeps?.authDeps,
    });

    const roomId =
      url.searchParams.get("roomId")?.trim() ||
      (typeof body.roomId === "string" ? body.roomId.trim() : "");
    if (!roomId) {
      throw new VdrError(400, "MISSING_ROOM_ID", "roomId is required.");
    }

    const service = handlerDeps?.service ?? getDefaultService();
    const result = await service.deleteRoom({
      teamId: auth.teamId,
      roomId,
    });

    return jsonResponse(result, 200);
  } catch (error) {
    return handleError(error);
  }
}
