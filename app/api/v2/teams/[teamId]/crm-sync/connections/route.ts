import {
  handleDeleteCrmConnection,
  handleGetCrmConnections,
  handlePostCrmConnection,
} from "./handlers";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ teamId: string }> | { teamId: string };
}

export async function GET(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const { teamId } = await context.params;
  return handleGetCrmConnections(request, teamId);
}

export async function POST(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const { teamId } = await context.params;
  return handlePostCrmConnection(request, teamId);
}

export async function DELETE(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const { teamId } = await context.params;
  return handleDeleteCrmConnection(request, teamId);
}
