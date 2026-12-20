import {
  handleDeleteAutonomousAgent,
  handleGetAutonomousAgent,
  handlePatchAutonomousAgent,
  handlePostAutonomousAgent,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetAutonomousAgent(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostAutonomousAgent(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatchAutonomousAgent(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteAutonomousAgent(request);
}
