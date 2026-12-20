import {
  handleCreateHardeningRun,
  handleDeleteHardeningRun,
  handleListHardeningRuns,
  handleUpdateHardeningRun,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleListHardeningRuns(request);
}

export async function POST(request: Request): Promise<Response> {
  return handleCreateHardeningRun(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handleUpdateHardeningRun(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteHardeningRun(request);
}
