import type { NextApiRequest, NextApiResponse } from "next";

import {
  auditView,
  mutateAudit,
} from "@/ee/features/due-diligence/api/service";
import { auditActionSchema } from "@/ee/features/due-diligence/api/validation";
import {
  IntelligenceError,
  assertJsonMutation,
  consumeIntelligenceRateLimit,
} from "@/ee/features/intelligence/security";

import { withTeamApi } from "@/lib/api/auth/with-session-team";

export const config = { api: { bodyParser: { sizeLimit: "64kb" } } };

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).end();
  }
  return withTeamApi(
    async (ctx) => {
      const roomId = typeof req.query.id === "string" ? req.query.id : "";
      const auditId =
        typeof req.query.auditId === "string" ? req.query.auditId : undefined;
      try {
        if (!roomId || roomId.length > 128 || (auditId && auditId.length > 128))
          throw new IntelligenceError(
            400,
            "Invalid data room or audit identifier.",
          );
        if (
          !(await consumeIntelligenceRateLimit(
            ctx.teamId,
            ctx.userId,
            req.method === "GET" ? "audit-read" : "audit-mutate",
            req.method === "GET" ? 120 : 30,
          ))
        ) {
          res.setHeader("Retry-After", "60");
          return res
            .status(429)
            .json({ error: "Too many requests. Try again in a minute." });
        }
        if (req.method === "GET")
          return res
            .status(200)
            .json(await auditView(ctx.teamId, roomId, auditId));
        assertJsonMutation(req);
        const result = auditActionSchema.safeParse(req.body);
        if (!result.success)
          return res.status(400).json({
            error: "Invalid audit request.",
            issues: result.error.issues.map((i) => ({
              path: i.path.join("."),
              message: i.message,
            })),
          });
        if (
          ["start", "retry", "compare"].includes(result.data.action) &&
          !(await consumeIntelligenceRateLimit(
            ctx.teamId,
            ctx.userId,
            "audit-processing",
            10,
            3_600_000,
          ))
        ) {
          res.setHeader("Retry-After", "3600");
          return res.status(429).json({
            error: "Processing rate limit reached for this workspace member.",
          });
        }
        return res
          .status(200)
          .json(await mutateAudit(ctx, roomId, result.data));
      } catch (error) {
        if (error instanceof IntelligenceError)
          return res.status(error.status).json({ error: error.message });
        if (
          error &&
          typeof error === "object" &&
          "code" in error &&
          error.code === "P2034"
        )
          return res.status(409).json({
            error: "The audit changed concurrently. Refresh and try again.",
          });
        // Never return provider/storage URLs, source text or raw database errors.
        return res.status(500).json({
          error:
            "The audit operation could not complete. Check server configuration and retry.",
        });
      }
    },
    { requiredPermissions: ["datarooms.read"], dataroomParam: "id" },
  )(req, res);
}
