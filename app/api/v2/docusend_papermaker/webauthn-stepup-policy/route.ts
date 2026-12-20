import {
  handleDeleteWebauthnStepupPolicy,
  handleGetWebauthnStepupPolicy,
  handlePatchWebauthnStepupPolicy,
  handlePostWebauthnStepupPolicy,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetWebauthnStepupPolicy(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostWebauthnStepupPolicy(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatchWebauthnStepupPolicy(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteWebauthnStepupPolicy(request);
}
