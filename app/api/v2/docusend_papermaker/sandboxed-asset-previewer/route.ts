import {
  handleDeletePreview,
  handleGetPreviews,
  handlePatchPreview,
  handlePostPreview,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetPreviews(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostPreview(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatchPreview(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeletePreview(request);
}
