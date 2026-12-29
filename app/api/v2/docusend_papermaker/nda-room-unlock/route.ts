import { createNdaRoomUnlockHandlers } from "./handlers";

export const dynamic = "force-dynamic";

const handlers = createNdaRoomUnlockHandlers();

export async function GET(request: Request): Promise<Response> {
  return handlers.GET(request);
}

export async function POST(request: Request): Promise<Response> {
  return handlers.POST(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlers.PATCH(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handlers.DELETE(request);
}
