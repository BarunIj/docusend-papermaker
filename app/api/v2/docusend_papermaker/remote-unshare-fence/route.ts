import {
  handleDeleteRemoteUnshareFence,
  handleGetRemoteUnshareFence,
  handlePatchRemoteUnshareFence,
  handlePostRemoteUnshareFence,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetRemoteUnshareFence(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostRemoteUnshareFence(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatchRemoteUnshareFence(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteRemoteUnshareFence(request);
}
