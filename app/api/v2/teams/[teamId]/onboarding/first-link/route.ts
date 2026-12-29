import { handleCreateFirstLink } from "./handlers";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ teamId: string }> | { teamId: string } },
): Promise<Response> {
  const { teamId } = await Promise.resolve(context.params);
  return handleCreateFirstLink(request, teamId);
}
