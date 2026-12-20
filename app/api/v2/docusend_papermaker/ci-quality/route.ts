import {
  handleDeleteCiQuality,
  handleGetCiQuality,
  handlePatchCiQuality,
  handlePostCiQuality,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetCiQuality(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostCiQuality(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatchCiQuality(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteCiQuality(request);
}
