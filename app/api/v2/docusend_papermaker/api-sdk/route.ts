import {
  handleDeleteApiSdk,
  handleGetApiSdk,
  handlePatchApiSdk,
  handlePostApiSdk,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetApiSdk(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostApiSdk(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatchApiSdk(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteApiSdk(request);
}
