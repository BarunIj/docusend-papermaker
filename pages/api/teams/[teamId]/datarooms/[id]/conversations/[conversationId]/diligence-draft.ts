import { withTeamApi } from "@/lib/api/auth/with-session-team";
import { getDiligenceDraft } from "@/lib/diligence-qa/draft";
import { ratelimit } from "@/lib/redis";

export const config = { maxDuration: 30 };

export default withTeamApi(
  async ({ req, res, userId, teamId }) => {
    res.setHeader("Cache-Control", "private, no-store");
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return res.status(405).end();
    }

    const { id: dataroomId, conversationId } = req.query;
    if (typeof dataroomId !== "string" || typeof conversationId !== "string") {
      return res.status(400).json({ error: "Invalid conversation." });
    }

    try {
      const { success, reason } = await ratelimit(6, "1 m").limit(
        `diligence-draft:${teamId}:${userId}`,
      );
      if (reason === "timeout") {
        return res
          .status(503)
          .json({ error: "Draft limits are unavailable. Please retry." });
      }
      if (!success) {
        return res.status(429).json({ error: "Try again in a minute." });
      }

      const result = await getDiligenceDraft({
        teamId,
        dataroomId,
        conversationId,
      });
      if (!result) {
        return res.status(404).json({
          error:
            "A draft requires a private question from a verified bidder with active room access.",
        });
      }
      return res.status(200).json(result);
    } catch {
      return res
        .status(500)
        .json({ error: "Could not prepare a cited draft." });
    }
  },
  { dataroomParam: "id", requiredPermissions: ["datarooms.read"] },
);
