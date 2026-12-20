import {
  handleDeletePlatformIntegration,
  handleGetPlatformIntegration,
  handlePatchPlatformIntegration,
  handlePostPlatformIntegration,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetPlatformIntegration(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostPlatformIntegration(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatchPlatformIntegration(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeletePlatformIntegration(request);
}
