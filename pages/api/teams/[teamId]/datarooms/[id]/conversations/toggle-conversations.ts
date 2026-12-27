import { NextApiRequest, NextApiResponse } from "next";

import toggleConversationsRoute from "@/ee/features/conversations/api/toggle-conversations-route";

import { withTieredRoom } from "@/lib/api/auth/with-session-team";

async function handler(req: NextApiRequest, res: NextApiResponse) {
  return toggleConversationsRoute(req, res);
}

export default withTieredRoom(handler);
