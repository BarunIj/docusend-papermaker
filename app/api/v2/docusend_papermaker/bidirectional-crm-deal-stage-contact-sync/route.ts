import {
  handleDeleteCrmDealSync,
  handleGetCrmDealSync,
  handlePatchCrmDealSync,
  handlePostCrmDealSync,
} from "../crm-deal-sync/handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetCrmDealSync(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostCrmDealSync(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatchCrmDealSync(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteCrmDealSync(request);
}
