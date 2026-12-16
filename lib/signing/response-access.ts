import type { NextApiRequest, NextApiResponse } from "next";

import type { Prisma } from "@prisma/client";

import {
  type SessionTeamContext,
  withTeamApi,
} from "@/lib/api/auth/with-session-team";
import { isDataroomScopedRole } from "@/lib/api/rbac/permissions";

// A single agreement can be reused in multiple rooms and on standalone
// documents. Seeing one response must never grant access to its siblings.
export function agreementScope({
  role,
  teamId,
  allowedDataroomIds,
}: SessionTeamContext) {
  const scoped = isDataroomScopedRole(role);
  const links: Prisma.LinkWhereInput = {
    teamId,
    ...(scoped && { dataroomId: { in: allowedDataroomIds } }),
  };
  const responses: Prisma.AgreementResponseWhereInput = scoped
    ? {
        view: {
          teamId,
          dataroomId: { in: allowedDataroomIds },
          dataroom: { teamId },
          link: links,
        },
      }
    : {};
  return { scoped, links, responses };
}

export function withAgreementResponses(
  handler: (ctx: {
    req: NextApiRequest;
    res: NextApiResponse;
    teamId: string;
    agreementId: string;
    where: Prisma.AgreementResponseWhereInput;
    scoped: boolean;
  }) => Promise<unknown>,
) {
  return withTeamApi(
    async (ctx) => {
      const { req, res, teamId } = ctx;
      res.setHeader("Cache-Control", "private, no-store");
      if (req.method !== "GET") {
        res.setHeader("Allow", "GET");
        return res.status(405).end();
      }

      const { agreementId } = req.query;
      if (typeof agreementId !== "string" || !agreementId) {
        return res.status(400).json({ error: "Missing agreement ID" });
      }
      const { scoped, responses } = agreementScope(ctx);
      if (scoped && !ctx.allowedDataroomIds.length) {
        return res.status(403).json({ error: "No assigned data room" });
      }

      return handler({
        req,
        res,
        teamId,
        agreementId,
        scoped,
        where: { agreementId, agreement: { teamId }, ...responses },
      });
    },
    { requiredPermissions: ["analytics.read"] },
  );
}
