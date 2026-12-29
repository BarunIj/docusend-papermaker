import {
  handleDeleteMultiRegion,
  handleGetMultiRegion,
  handlePatchMultiRegion,
  handlePostMultiRegion,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetMultiRegion(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostMultiRegion(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatchMultiRegion(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteMultiRegion(request);
}
