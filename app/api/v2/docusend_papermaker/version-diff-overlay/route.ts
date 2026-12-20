import {
  handleDeleteVersionDiffOverlay,
  handleGetVersionDiffOverlay,
  handlePatchVersionDiffOverlay,
  handlePostVersionDiffOverlay,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetVersionDiffOverlay(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostVersionDiffOverlay(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatchVersionDiffOverlay(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteVersionDiffOverlay(request);
}
