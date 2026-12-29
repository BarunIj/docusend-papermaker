import {
  handleDeleteVdrAiQa,
  handleGetVdrAiQa,
  handlePatchVdrAiQa,
  handlePostVdrAiQa,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetVdrAiQa(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostVdrAiQa(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatchVdrAiQa(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteVdrAiQa(request);
}
