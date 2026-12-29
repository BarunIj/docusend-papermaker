import {
  handleCheckViewerPaywallAccess,
  handleStartPaywallCheckout,
} from "./handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleCheckViewerPaywallAccess(request);
}

export async function POST(request: Request): Promise<Response> {
  return handleStartPaywallCheckout(request);
}
