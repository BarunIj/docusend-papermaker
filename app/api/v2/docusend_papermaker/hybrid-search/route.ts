import {
  handleDeleteHybridSearch,
  handleGetHybridSearch,
  handlePatchHybridSearch,
  handlePostHybridSearch,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetHybridSearch(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostHybridSearch(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatchHybridSearch(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteHybridSearch(request);
}
