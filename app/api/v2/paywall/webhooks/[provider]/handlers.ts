import {
  PaywallRepository,
  PrismaPaywallRepository,
} from "@/lib/paywall/paywall-repository";
import {
  PaywallService,
  normalizePaywallWebhookProvider,
} from "@/lib/paywall/paywall-service";

import { mapPaywallError } from "../../links/[linkId]/handlers";

export interface WebhookRouteContext {
  params: Promise<{ provider: string }> | { provider: string };
}

export interface WebhookHandlerDeps {
  repository?: PaywallRepository;
  service?: PaywallService;
}

export async function handlePaywallWebhook(
  request: Request,
  ctx: WebhookRouteContext,
  deps?: WebhookHandlerDeps,
): Promise<Response> {
  try {
    const resolved = await ctx.params;
    const provider = normalizePaywallWebhookProvider(
      (resolved?.provider || "").trim(),
    );
    const rawBody = await request.text();
    const service =
      deps?.service ??
      new PaywallService({
        repository:
          deps?.repository ??
          new PrismaPaywallRepository((await import("@/lib/prisma")).default),
      });
    const result = await service.processWebhook(
      provider,
      rawBody,
      request.headers,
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
