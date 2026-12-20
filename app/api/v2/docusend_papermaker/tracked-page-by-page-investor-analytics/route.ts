import {
  handleCreateAnalyticsSession,
  handleDeleteAnalyticsSession,
  handleListAnalyticsSessions,
  handleRecordPageDwell,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleListAnalyticsSessions(request);
}

export async function POST(request: Request): Promise<Response> {
  return handleCreateAnalyticsSession(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handleRecordPageDwell(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteAnalyticsSession(request);
}
