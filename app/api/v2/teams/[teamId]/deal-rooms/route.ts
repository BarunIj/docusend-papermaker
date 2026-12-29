import { handleCreateDealRoom, handleListDealRooms } from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ teamId: string }> },
): Promise<Response> {
  const { teamId } = await context.params;
  return handleListDealRooms(request, teamId);
}

export async function POST(
  request: Request,
  context: { params: Promise<{ teamId: string }> },
): Promise<Response> {
  const { teamId } = await context.params;
  return handleCreateDealRoom(request, teamId);
}
