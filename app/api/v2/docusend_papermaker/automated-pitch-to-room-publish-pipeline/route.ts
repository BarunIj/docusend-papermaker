import {
  handleDeletePitchPublish,
  handleGetPitchPublish,
  handlePatchPitchPublish,
  handlePostPitchPublish,
} from "../pitch-publish-pipeline/handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetPitchPublish(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostPitchPublish(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatchPitchPublish(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeletePitchPublish(request);
}
