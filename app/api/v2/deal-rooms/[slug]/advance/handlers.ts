import { PrismaDealRoomRepository } from "@/lib/deal-room/prisma-repository";
import {
  DealRoomService,
  type AdvanceStageInput,
} from "@/lib/deal-room/service";
import { DealRoomError } from "@/lib/deal-room/types";

export interface PublicDealRoomHandlerDeps {
  service?: DealRoomService;
}

function getService(deps?: PublicDealRoomHandlerDeps): DealRoomService {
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

export async function handleAdvanceDealRoomStage(
  request: Request,
  slug: string,
  deps?: PublicDealRoomHandlerDeps,
): Promise<Response> {
  try {
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return jsonResponse(
        { error: "Invalid JSON request body", code: "INVALID_JSON" },
        400,
      );
    }

    const svc = getService(deps);
    if (body.action === "VIEW") {
      const started = await svc.startBuyerView(
        slug,
        String(body.buyerEmail || ""),
        typeof body.buyerName === "string" ? body.buyerName : null,
      );
      return jsonResponse(started, 200);
    }

    const authHeader = request.headers.get("authorization") || "";
    const bearerMatch = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    const buyerToken =
      (bearerMatch ? bearerMatch[1].trim() : undefined) ||
      (typeof body.buyerToken === "string" ? body.buyerToken : undefined);

    const result = await svc.advanceStage({
      slug,
      buyerToken,
      targetStage: body.targetStage as AdvanceStageInput["targetStage"],
      packageId:
        typeof body.packageId === "string" ? body.packageId : undefined,
      signatureEnvelopeId:
        typeof body.signatureEnvelopeId === "string"
          ? body.signatureEnvelopeId
          : undefined,
      paymentIntentId:
        typeof body.paymentIntentId === "string"
          ? body.paymentIntentId
          : undefined,
      paidAmountCents:
        typeof body.paidAmountCents === "number"
          ? body.paidAmountCents
          : undefined,
      bookingId:
        typeof body.bookingId === "string" ? body.bookingId : undefined,
      idempotencyKey: String(body.idempotencyKey || ""),
      expectedVersion:
        typeof body.expectedVersion === "number"
          ? body.expectedVersion
          : undefined,
    });
    return jsonResponse(result, 200);
  } catch (err) {
    if (err instanceof DealRoomError) {
      return jsonResponse(
        { error: err.message, code: err.code },
        err.httpStatus,
      );
    }
    return jsonResponse(
      { error: "Internal server error", code: "INTERNAL_ERROR" },
      500,
    );
  }
}
