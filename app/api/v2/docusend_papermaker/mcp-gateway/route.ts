import {
  handleDeleteMcpGateway,
  handleGetMcpGateway,
  handlePatchMcpGateway,
  handlePostMcpGateway,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetMcpGateway(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostMcpGateway(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatchMcpGateway(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteMcpGateway(request);
}
