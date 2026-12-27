import { NextApiRequest, NextApiResponse } from "next";

import handleRoute from "@/ee/features/dataroom-invitations/api/group-invite";

import { withTieredRoom } from "@/lib/api/auth/with-session-team";

export const config = {
  maxDuration: 300,
};

async function handler(req: NextApiRequest, res: NextApiResponse) {
  return handleRoute(req, res);
}

export default withTieredRoom(handler);
