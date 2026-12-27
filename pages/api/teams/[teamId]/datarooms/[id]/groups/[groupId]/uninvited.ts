import { NextApiRequest, NextApiResponse } from "next";

import handleRoute from "@/ee/features/dataroom-invitations/api/uninvited";

import { withTieredRoom } from "@/lib/api/auth/with-session-team";

async function handler(req: NextApiRequest, res: NextApiResponse) {
  return handleRoute(req, res);
}

export default withTieredRoom(handler);
