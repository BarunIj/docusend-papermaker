import { NextApiRequest, NextApiResponse } from "next";

import { withTieredRoom } from "@/lib/api/auth/with-session-team";
import { handleBulkLinkImport } from "@/lib/api/links/bulk-import";

export const config = {
  supportsResponseStreaming: true,
  maxDuration: 120,
};

async function handle(req: NextApiRequest, res: NextApiResponse) {
  const { teamId, id } = req.query as { teamId: string; id: string };

  return handleBulkLinkImport(req, res, {
    teamId,
    targetId: id,
    linkType: "DATAROOM_LINK",
  });
}

export default withTieredRoom(handle);
