import {
  handleDeleteEnterpriseScim,
  handleGetEnterpriseScim,
  handlePatchEnterpriseScim,
  handlePostEnterpriseScim,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetEnterpriseScim(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostEnterpriseScim(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatchEnterpriseScim(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteEnterpriseScim(request);
}
