import { NextApiRequest, NextApiResponse } from "next";

import publishFAQRoute from "@/ee/features/conversations/api/team-faqs-route";

import { withTieredRoom } from "@/lib/api/auth/with-session-team";

async function handler(req: NextApiRequest, res: NextApiResponse) {
  return await publishFAQRoute(req, res);
}

export default withTieredRoom(handler);
