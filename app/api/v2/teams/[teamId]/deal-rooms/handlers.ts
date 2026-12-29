import {
  type AuthDependencies,
  AuthGuardError,
  requireTeamAuth,
} from "@/lib/api/v2/docusend-auth";
import { PrismaDealRoomRepository } from "@/lib/deal-room/prisma-repository";
import {
  type CreateDealRoomInput,
  DealRoomService,
} from "@/lib/deal-room/service";
import { DealRoomError } from "@/lib/deal-room/types";

export interface TeamDealRoomHandlerDeps {
  authDeps?: Partial<AuthDependencies>;
  service?: DealRoomService;
}

function getService(deps?: TeamDealRoomHandlerDeps): DealRoomService {
  return deps?.service ?? new DealRoomService(new PrismaDealRoomRepository());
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

function handleError(err: unknown): Response {
  if (err instanceof AuthGuardError) {
    return jsonResponse({ error: err.message, code: err.code }, err.httpStatus);
  }
  if (err instanceof DealRoomError) {
    return jsonResponse({ error: err.message, code: err.code }, err.httpStatus);
  }
  return jsonResponse(
    { error: "Internal server error", code: "INTERNAL_ERROR" },
    500,
  );
}

export async function handleListDealRooms(
  request: Request,
  teamId: string,
  deps?: TeamDealRoomHandlerDeps,
): Promise<Response> {
  try {
    await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps?.authDeps,
    });
    const rooms = await getService(deps).listDealRooms(teamId);
    return jsonResponse({ dealRooms: rooms }, 200);
  } catch (err) {
    return handleError(err);
  }
}

export async function handleCreateDealRoom(
  request: Request,
  teamId: string,
  deps?: TeamDealRoomHandlerDeps,
): Promise<Response> {
  try {
    await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps?.authDeps,
    });
    let payload: CreateDealRoomInput;
    try {
      payload = (await request.json()) as CreateDealRoomInput;
    } catch {
      return jsonResponse(
        { error: "Invalid JSON request body", code: "INVALID_JSON" },
        400,
      );
    }
    const created = await getService(deps).createDealRoom(teamId, payload);
    return jsonResponse({ dealRoom: created }, 201);
  } catch (err) {
    return handleError(err);
  }
}
