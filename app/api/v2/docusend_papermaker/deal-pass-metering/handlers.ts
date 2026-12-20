import { z, ZodError } from "zod";
import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import {
  createDefaultDealPassService,
  DealPassError,
  DealPassMeteringService,
  EnvConfigError,
} from "@/lib/deal-pass-metering";

const NonEmptyId = z.string().trim().min(1).max(128);
const MetadataSchema = z.record(z.string(), z.unknown()).optional();

const GetQuerySchema = z.object({
  teamId: NonEmptyId,
});

const CreatePassBodySchema = z.object({
  teamId: NonEmptyId,
  operation: z.literal("CREATE_PASS").optional(),
  dealId: NonEmptyId,
  invoiceProviderRef: z.string().trim().max(255).nullable().optional(),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
  metadata: MetadataSchema,
});

const RecordUsageBodySchema = z.object({
  teamId: NonEmptyId,
  operation: z.literal("RECORD_USAGE"),
  passId: NonEmptyId,
  eventType: z.enum(["USAGE_RECORDED", "WEBHOOK_VERIFIED"]).optional(),
  units: z.number().int().min(1).max(10_000).optional(),
  idempotencyKey: z.string().trim().min(1).max(128),
  webhookPayload: z.string().min(1).max(32_000).optional(),
  webhookSignatureHex: z.string().trim().min(1).max(256).optional(),
  metadata: MetadataSchema,
});

const PostBodySchema = z.union([RecordUsageBodySchema, CreatePassBodySchema]);

const PatchBodySchema = z.discriminatedUnion("action", [
  z.object({
    teamId: NonEmptyId,
    action: z.literal("UPGRADE_TO_ANNUAL"),
    passId: NonEmptyId,
    version: z.number().int().min(1),
    annualPlanPriceCents: z.number().int().min(1).max(100_000_000).optional(),
    idempotencyKey: z.string().trim().min(1).max(128),
    metadata: MetadataSchema,
  }),
  z.object({
    teamId: NonEmptyId,
    action: z.literal("CANCEL"),
    passId: NonEmptyId,
    version: z.number().int().min(1),
    idempotencyKey: z.string().trim().min(1).max(128),
    metadata: MetadataSchema,
  }),
  z.object({
    teamId: NonEmptyId,
    action: z.literal("UPDATE_INVOICE_REF"),
    passId: NonEmptyId,
    version: z.number().int().min(1),
    invoiceProviderRef: z.string().trim().min(1).max(255),
    idempotencyKey: z.string().trim().min(1).max(128),
    metadata: MetadataSchema,
  }),
  z.object({
    teamId: NonEmptyId,
    action: z.literal("VERIFY_WEBHOOK"),
    passId: NonEmptyId,
    version: z.number().int().min(1),
    webhookPayload: z.string().min(1).max(32_000),
    webhookSignatureHex: z.string().trim().min(1).max(256),
    idempotencyKey: z.string().trim().min(1).max(128),
    metadata: MetadataSchema,
  }),
]);

const DeleteParamsSchema = z.object({
  teamId: NonEmptyId,
  passId: NonEmptyId,
});

export interface DealPassHandlerDeps {
  service?: DealPassMeteringService;
  authDeps?: Partial<AuthDependencies>;
}

let defaultServiceInstance: DealPassMeteringService | null = null;

function getDefaultService(): DealPassMeteringService {
  if (!defaultServiceInstance) {
    defaultServiceInstance = createDefaultDealPassService();
  }
  return defaultServiceInstance;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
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
  if (error instanceof EnvConfigError) {
    return jsonResponse({ error: error.code, message: error.message }, 500);
  }
  if (error instanceof DealPassError) {
    return jsonResponse(
      { error: error.code, message: error.message },
      error.httpStatus,
    );
  }
  if (error instanceof ZodError) {
    return jsonResponse(
      {
        error: "VALIDATION_ERROR",
        message: "Invalid request parameters.",
        issues: error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
      400,
    );
  }
  return jsonResponse(
    {
      error: "INTERNAL_SERVER_ERROR",
      message: "An unexpected error occurred.",
    },
    500,
  );
}

async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new DealPassError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
}

export async function handleGet(
  request: Request,
  deps: DealPassHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = GetQuerySchema.parse({
      teamId: url.searchParams.get("teamId") ?? "",
    });
    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps,
    });
    const service = deps.service ?? getDefaultService();
    const status = await service.getStatus(auth.teamId);
    return jsonResponse(status, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePost(
  request: Request,
  deps: DealPassHandlerDeps = {},
): Promise<Response> {
  try {
    const raw = await readJsonBody(request);
    const parsed = PostBodySchema.parse(raw);
    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps,
    });
    const service = deps.service ?? getDefaultService();
    const headerIdemKey = request.headers.get("idempotency-key")?.trim();

    if (parsed.operation === "RECORD_USAGE") {
      const result = await service.recordUsage(auth.teamId, auth.userId, {
        passId: parsed.passId,
        eventType: parsed.eventType,
        units: parsed.units,
        idempotencyKey: parsed.idempotencyKey || headerIdemKey || "",
        webhookPayload: parsed.webhookPayload,
        webhookSignatureHex: parsed.webhookSignatureHex,
        metadata: parsed.metadata,
      });
      return jsonResponse(result, result.deduplicated ? 200 : 201);
    }

    const result = await service.createPass(auth.teamId, auth.userId, {
      dealId: parsed.dealId,
      invoiceProviderRef: parsed.invoiceProviderRef,
      idempotencyKey: parsed.idempotencyKey ?? headerIdemKey,
      metadata: parsed.metadata,
    });
    return jsonResponse(result, result.deduplicated ? 200 : 201);
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePatch(
  request: Request,
  deps: DealPassHandlerDeps = {},
): Promise<Response> {
  try {
    const raw = await readJsonBody(request);
    const parsed = PatchBodySchema.parse(raw);
    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });
    const service = deps.service ?? getDefaultService();
    const result = await service.updatePass(auth.teamId, auth.userId, parsed);
    return jsonResponse(result, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDelete(
  request: Request,
  deps: DealPassHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const queryTeamId = url.searchParams.get("teamId");
    const queryPassId = url.searchParams.get("passId");

    let candidate: { teamId: unknown; passId: unknown };
    if (queryTeamId !== null || queryPassId !== null) {
      candidate = { teamId: queryTeamId, passId: queryPassId };
    } else {
      const body = (await readJsonBody(request)) as Record<string, unknown>;
      candidate = { teamId: body?.teamId, passId: body?.passId };
    }

    const parsed = DeleteParamsSchema.parse(candidate);
    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });
    const service = deps.service ?? getDefaultService();
    const result = await service.deletePass(
      auth.teamId,
      auth.userId,
      parsed.passId,
    );
    return jsonResponse(result, 200);
  } catch (error) {
    return handleError(error);
  }
}
