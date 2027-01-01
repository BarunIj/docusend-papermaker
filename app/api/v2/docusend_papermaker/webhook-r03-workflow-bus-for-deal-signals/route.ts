import {
  handleDeleteDealSignalBus,
  handleGetDealSignalBus,
  handlePatchDealSignalBus,
  handlePostDealSignalBus,
} from "../deal-signal-bus/handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetDealSignalBus(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlePostDealSignalBus(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatchDealSignalBus(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteDealSignalBus(request);
}
