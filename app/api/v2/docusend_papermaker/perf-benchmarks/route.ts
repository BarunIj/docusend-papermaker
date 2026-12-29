import {
  handleDeletePerfBenchmarks,
  handleGetPerfBenchmarks,
  handlePatchPerfBenchmarks,
  handlePostPerfBenchmarks,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetPerfBenchmarks(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostPerfBenchmarks(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatchPerfBenchmarks(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeletePerfBenchmarks(request);
}
