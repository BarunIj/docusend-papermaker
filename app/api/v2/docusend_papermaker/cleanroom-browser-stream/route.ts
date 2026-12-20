import {
  handleCreateCleanroomStream,
  handleDeleteCleanroomStream,
  handleGetCleanroomStreams,
  handleUpdateCleanroomStream,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetCleanroomStreams(request);
}

export async function POST(request: Request): Promise<Response> {
  return handleCreateCleanroomStream(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handleUpdateCleanroomStream(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteCleanroomStream(request);
}
