import { handleGetBillingUsage } from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ teamId: string }> | { teamId: string } },
): Promise<Response> {
  const { teamId } = await Promise.resolve(context.params);
  return handleGetBillingUsage(request, teamId);
}
