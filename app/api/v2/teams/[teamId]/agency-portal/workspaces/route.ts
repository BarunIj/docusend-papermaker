import {
  handleGetAgencyWorkspaces,
  handlePostAgencyWorkspace,
} from "./handlers";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ teamId: string }> | { teamId: string };
}

export async function GET(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const { teamId } = await Promise.resolve(context.params);
  return handleGetAgencyWorkspaces(request, teamId);
}

export async function POST(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const { teamId } = await Promise.resolve(context.params);
  return handlePostAgencyWorkspace(request, teamId);
}
