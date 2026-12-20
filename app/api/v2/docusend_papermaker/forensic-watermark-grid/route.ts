import {
  handleDeleteForensicWatermarkGrid,
  handleGetForensicWatermarkGrids,
  handlePatchForensicWatermarkGrid,
  handlePostForensicWatermarkGrid,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetForensicWatermarkGrids(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostForensicWatermarkGrid(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatchForensicWatermarkGrid(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteForensicWatermarkGrid(request);
}
