import {
  handleCreateOverlay,
  handleDeleteOverlay,
  handleGetOverlays,
  handleUpdateOverlay,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetOverlays(request);
}

export async function POST(request: Request): Promise<Response> {
  return handleCreateOverlay(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handleUpdateOverlay(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteOverlay(request);
}
