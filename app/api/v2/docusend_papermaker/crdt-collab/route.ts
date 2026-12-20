import {
  handleDeleteCrdtCollab,
  handleGetCrdtCollab,
  handlePatchCrdtCollab,
  handlePostCrdtCollab,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetCrdtCollab(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostCrdtCollab(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatchCrdtCollab(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteCrdtCollab(request);
}
