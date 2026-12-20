import { WebhookRouteContext, handlePaywallWebhook } from "./handlers";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: WebhookRouteContext,
): Promise<Response> {
  return handlePaywallWebhook(request, context);
}
