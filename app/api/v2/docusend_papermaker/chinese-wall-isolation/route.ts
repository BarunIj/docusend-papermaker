import {
  handleCreateChineseWallPolicy,
  handleDeleteChineseWallPolicy,
  handleGetChineseWallPolicies,
  handleUpdateChineseWallPolicy,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetChineseWallPolicies(request);
}

export async function POST(request: Request): Promise<Response> {
  return handleCreateChineseWallPolicy(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handleUpdateChineseWallPolicy(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteChineseWallPolicy(request);
}
