import {
  handleDeleteDesktopSync,
  handleGetDesktopSync,
  handlePatchDesktopSync,
  handlePostDesktopSync,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetDesktopSync(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostDesktopSync(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatchDesktopSync(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteDesktopSync(request);
}
