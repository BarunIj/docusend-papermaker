import {
  handleGetAgencyPortal,
  handlePutAgencyPortal,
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
  return handleGetAgencyPortal(request, teamId);
}

export async function PUT(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const { teamId } = await Promise.resolve(context.params);
  return handlePutAgencyPortal(request, teamId);
}
