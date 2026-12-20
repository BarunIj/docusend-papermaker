import {
  LinkRouteContext,
  handleDisableLinkPaywall,
  handleGetLinkPaywall,
  handleUpsertLinkPaywall,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: LinkRouteContext,
): Promise<Response> {
  return handleGetLinkPaywall(request, context);
}

export async function PUT(
  request: Request,
  context: LinkRouteContext,
): Promise<Response> {
  return handleUpsertLinkPaywall(request, context);
}

export async function DELETE(
  request: Request,
  context: LinkRouteContext,
): Promise<Response> {
  return handleDisableLinkPaywall(request, context);
}
