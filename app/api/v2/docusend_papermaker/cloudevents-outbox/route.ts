import {
  handleDeleteCloudEventsOutbox,
  handleGetCloudEventsOutbox,
  handlePatchCloudEventsOutbox,
  handlePostCloudEventsOutbox,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetCloudEventsOutbox(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostCloudEventsOutbox(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatchCloudEventsOutbox(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteCloudEventsOutbox(request);
}
