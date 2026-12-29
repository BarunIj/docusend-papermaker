import { handleGetCrmWebhooks, handlePostCrmWebhook } from "./handlers";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ teamId: string }> | { teamId: string };
}

export async function GET(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const { teamId } = await context.params;
  return handleGetCrmWebhooks(request, teamId);
}

export async function POST(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const { teamId } = await context.params;
  return handlePostCrmWebhook(request, teamId);
}
