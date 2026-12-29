import {
  handleDeleteDealPortalCnameSsl,
  handleGetDealPortalCnameSsl,
  handlePatchDealPortalCnameSsl,
  handlePostDealPortalCnameSsl,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetDealPortalCnameSsl(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostDealPortalCnameSsl(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatchDealPortalCnameSsl(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteDealPortalCnameSsl(request);
}
