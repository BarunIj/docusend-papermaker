import {
  handleDeleteLiveCobrowsing,
  handleGetLiveCobrowsing,
  handlePatchLiveCobrowsing,
  handlePostLiveCobrowsing,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetLiveCobrowsing(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostLiveCobrowsing(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatchLiveCobrowsing(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteLiveCobrowsing(request);
}
