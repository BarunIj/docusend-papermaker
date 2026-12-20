export const dynamic = "force-dynamic";

import {
  handleDelete,
  handleGet,
  handlePatch,
  handlePost,
} from "./handlers.ts";

export async function GET(request: Request): Promise<Response> {
  return handleGet(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePost(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatch(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDelete(request);
}
