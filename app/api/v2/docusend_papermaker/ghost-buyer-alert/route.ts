import {
  handleDeleteGhostBuyerAlert,
  handleGetGhostBuyerAlert,
  handlePatchGhostBuyerAlert,
  handlePostGhostBuyerAlert,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetGhostBuyerAlert(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostGhostBuyerAlert(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatchGhostBuyerAlert(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteGhostBuyerAlert(request);
}
