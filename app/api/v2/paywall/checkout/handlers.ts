import {
  PaywallRepository,
  PrismaPaywallRepository,
} from "@/lib/paywall/paywall-repository";
import { PaywallService } from "@/lib/paywall/paywall-service";

import { mapPaywallError } from "../links/[linkId]/handlers";

export interface CheckoutHandlerDeps {
  repository?: PaywallRepository;
  service?: PaywallService;
}

async function resolveService(
  deps?: CheckoutHandlerDeps,
): Promise<PaywallService> {
  if (deps?.service) {
    return deps.service;
  }
  const repository =
    deps?.repository ??
    new PrismaPaywallRepository((await import("@/lib/prisma")).default);
  return new PaywallService({ repository });
}

export async function handleCheckViewerPaywallAccess(
  request: Request,
  deps?: CheckoutHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const linkId = (url.searchParams.get("linkId") || "").trim();
    if (!linkId) {
      return new Response(
        JSON.stringify({
          error: {
            code: "MISSING_LINK_ID",
            message: "Query parameter linkId is required",
          },
        }),
        {
          status: 400,
          headers: { "content-type": "application/json; charset=utf-8" },
        },
      );
    }
    const service = await resolveService(deps);
    const result = await service.checkViewerEntitlement(
      linkId,
      request.headers.get("cookie"),
    );
    return new Response(JSON.stringify({ data: result }), {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  } catch (err) {
    return mapPaywallError(err);
  }
}

export async function handleStartPaywallCheckout(
  request: Request,
  deps?: CheckoutHandlerDeps,
): Promise<Response> {
  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return new Response(
        JSON.stringify({
          error: {
            code: "INVALID_JSON",
            message: "Request body must be valid JSON",
          },
        }),
        {
          status: 400,
          headers: { "content-type": "application/json; charset=utf-8" },
        },
      );
    }

    const service = await resolveService(deps);
    const result = await service.startCheckoutOrUnlock(body);
    const headers: Record<string, string> = {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    };
    if (result.setCookieHeader) {
      headers["set-cookie"] = result.setCookieHeader;
    }

    return new Response(
      JSON.stringify({
        data: {
          mode: result.mode,
          checkoutUrl: result.checkoutUrl ?? null,
          purchaseId: result.purchaseId,
        },
      }),
      { status: 200, headers },
    );
  } catch (err) {
    return mapPaywallError(err);
  }
}
