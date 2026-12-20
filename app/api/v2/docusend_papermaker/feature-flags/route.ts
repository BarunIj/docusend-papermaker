import {
  handleDeleteFeatureFlags,
  handleGetFeatureFlags,
  handlePatchFeatureFlags,
  handlePostFeatureFlags,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetFeatureFlags(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostFeatureFlags(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatchFeatureFlags(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteFeatureFlags(request);
}
