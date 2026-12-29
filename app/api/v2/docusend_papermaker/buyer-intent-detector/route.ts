import {
  handleDeleteBuyerIntent,
  handleGetBuyerIntent,
  handlePatchBuyerIntent,
  handlePostBuyerIntent,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetBuyerIntent(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostBuyerIntent(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatchBuyerIntent(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteBuyerIntent(request);
}
