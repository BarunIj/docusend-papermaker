import { ZodError } from "zod";
import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
  type TeamMemberRole,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  CreateBriefcaseSchema,
  DeleteBriefcaseSchema,
  ListBriefcaseQuerySchema,
  OFFLINE_BRIEFCASE_FEATURE_ID,
  OfflineBriefcaseError,
  OfflineBriefcaseService,
  PatchBriefcaseSchema,
  PrismaOfflineBriefcaseRepository,
} from "@/lib/offline-briefcase";

export interface OfflineBriefcaseHandlerDeps {
  service?: OfflineBriefcaseService;
  authDeps?: Partial<AuthDependencies>;
}

const READ_ROLES: TeamMemberRole[] = ["ADMIN", "MANAGER", "MEMBER"];
const WRITE_ROLES: TeamMemberRole[] = ["ADMIN", "MANAGER"];
const DELETE_ROLES: TeamMemberRole[] = ["ADMIN"];

let defaultService: OfflineBriefcaseService | null = null;

function getDefaultService(): OfflineBriefcaseService {
  if (!defaultService) {
    defaultService = new OfflineBriefcaseService({
      repository: new PrismaOfflineBriefcaseRepository(),
    });
  }
  return defaultService;
}

function jsonResponse(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function mapError(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      {
        error: error.message,
        code: error.code,
        featureId: OFFLINE_BRIEFCASE_FEATURE_ID,
      },
      error.httpStatus,
    );
  }
  if (error instanceof EnvConfigError) {
    return jsonResponse(
      {
        error: error.message,
        code: error.code,
        featureId: OFFLINE_BRIEFCASE_FEATURE_ID,
      },
      500,
    );
  }
  if (error instanceof OfflineBriefcaseError) {
    return jsonResponse(
      {
        error: error.message,
        code: error.code,
        details: error.details,
        featureId: OFFLINE_BRIEFCASE_FEATURE_ID,
      },
      error.httpStatus,
    );
  }
  if (error instanceof ZodError) {
    return jsonResponse(
      {
        error: "Validation failed",
        code: "VALIDATION_ERROR",
        issues: error.issues,
        featureId: OFFLINE_BRIEFCASE_FEATURE_ID,
      },
      400,
    );
  }
  return jsonResponse(
    { error: "Internal server error", code: "INTERNAL_ERROR" },
    500,
  );
}

async function parseJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const parsed = await request.json();
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    throw new OfflineBriefcaseError(
      "INVALID_JSON",
      "Request body must be valid JSON.",
      400,
    );
  }
}

export async function handleGet(
  request: Request,
  deps: OfflineBriefcaseHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const teamId = url.searchParams.get("teamId")?.trim() || undefined;
    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: READ_ROLES,
      deps: deps.authDeps,
    });
    const query = ListBriefcaseQuerySchema.parse({
      status: url.searchParams.get("status") || undefined,
      recipientUserId: url.searchParams.get("recipientUserId") || undefined,
      limit: url.searchParams.get("limit") || undefined,
    });
    const service = deps.service ?? getDefaultService();
    const result = await service.listBundles({
      teamId: auth.teamId,
      status: query.status,
      recipientUserId: query.recipientUserId,
      limit: query.limit,
    });
    return jsonResponse(result as unknown as Record<string, unknown>, 200);
  } catch (error) {
    return mapError(error);
  }
}

export async function handlePost(
  request: Request,
  deps: OfflineBriefcaseHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const body = await parseJson(request);
    const teamId =
      url.searchParams.get("teamId")?.trim() ||
      (typeof body.teamId === "string" ? body.teamId.trim() : undefined);
    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: WRITE_ROLES,
      deps: deps.authDeps,
    });
    const input = CreateBriefcaseSchema.parse(body);
    const idempotencyKey =
      request.headers.get("idempotency-key")?.trim() || input.idempotencyKey;
    const service = deps.service ?? getDefaultService();
    const result = await service.createBundle({
      teamId: auth.teamId,
      actorId: auth.userId,
      input,
      idempotencyKey,
    });
    return jsonResponse(
      {
        featureId: OFFLINE_BRIEFCASE_FEATURE_ID,
        bundle: result.bundle,
        deduplicated: result.deduplicated,
      },
      result.deduplicated ? 200 : 201,
    );
  } catch (error) {
    return mapError(error);
  }
}

export async function handlePatch(
  request: Request,
  deps: OfflineBriefcaseHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const body = await parseJson(request);
    const teamId =
      url.searchParams.get("teamId")?.trim() ||
      (typeof body.teamId === "string" ? body.teamId.trim() : undefined);
    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: WRITE_ROLES,
      deps: deps.authDeps,
    });
    const input = PatchBriefcaseSchema.parse(body);
    const service = deps.service ?? getDefaultService();
    const result = await service.mutateBundle({
      teamId: auth.teamId,
      actorId: auth.userId,
      input,
    });
    return jsonResponse(
      {
        featureId: OFFLINE_BRIEFCASE_FEATURE_ID,
        ...result,
      },
      200,
    );
  } catch (error) {
    return mapError(error);
  }
}

export async function handleDelete(
  request: Request,
  deps: OfflineBriefcaseHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const body = request.body ? await parseJson(request) : {};
    const teamId =
      url.searchParams.get("teamId")?.trim() ||
      (typeof body.teamId === "string" ? body.teamId.trim() : undefined);
    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: DELETE_ROLES,
      deps: deps.authDeps,
    });
    const parsed = DeleteBriefcaseSchema.parse({
      id: url.searchParams.get("id")?.trim() || body.id,
    });
    const service = deps.service ?? getDefaultService();
    const result = await service.deleteBundle({
      teamId: auth.teamId,
      id: parsed.id,
    });
    return jsonResponse(
      { featureId: OFFLINE_BRIEFCASE_FEATURE_ID, ...result },
      200,
    );
  } catch (error) {
    return mapError(error);
  }
}
