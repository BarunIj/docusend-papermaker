import { handleAdvanceDealRoomStage } from "./handlers";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await context.params;
  return handleAdvanceDealRoomStage(request, slug);
}
