import {
  handleDeleteTelemetrySlo,
  handleGetTelemetrySlo,
  handlePatchTelemetrySlo,
  handlePostTelemetrySlo,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetTelemetrySlo(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostTelemetrySlo(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatchTelemetrySlo(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteTelemetrySlo(request);
}
