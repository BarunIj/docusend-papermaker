import { handleBillingWebhook } from "./handlers";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ provider: string }> | { provider: string } },
): Promise<Response> {
  const { provider } = await Promise.resolve(context.params);
  return handleBillingWebhook(request, provider);
}
