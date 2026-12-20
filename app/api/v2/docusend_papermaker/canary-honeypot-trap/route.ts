import {
  handleDeleteCanaryHoneypotTrap,
  handleGetCanaryHoneypotTrap,
  handlePatchCanaryHoneypotTrap,
  handlePostCanaryHoneypotTrap,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetCanaryHoneypotTrap(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostCanaryHoneypotTrap(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatchCanaryHoneypotTrap(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteCanaryHoneypotTrap(request);
}
