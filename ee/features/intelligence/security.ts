import type { NextApiRequest } from "next";

import prisma from "@/lib/prisma";

export class IntelligenceError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = "IntelligenceError";
  }
}

/** JSON-only mutations with same-origin browser enforcement, in addition to session auth. */
export function assertJsonMutation(req: Pick<NextApiRequest, "headers">) {
  if (
    req.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase() !==
    "application/json"
  ) {
    throw new IntelligenceError(415, "Send application/json.");
  }
  if (req.headers["sec-fetch-site"] === "cross-site") {
    throw new IntelligenceError(403, "Cross-site requests are not permitted.");
  }
  const origin = req.headers.origin;
  if (origin) {
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      throw new IntelligenceError(403, "Invalid request origin.");
    }
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.origin !== origin ||
      url.host !== req.headers.host?.toLowerCase()
    ) {
      throw new IntelligenceError(
        403,
        "Cross-site requests are not permitted.",
      );
    }
  }
}

/** Atomic fixed-window limit shared by every web replica; no Redis credential dependency. */
export async function consumeIntelligenceRateLimit(
  teamId: string,
  userId: string,
  operation: string,
  limit = 30,
  windowMs = 60_000,
) {
  const bucket = Math.floor(Date.now() / windowMs);
  const id = `${teamId}:${userId}:${operation}:${bucket}`;
  const row = await prisma.intelligenceRateLimit.upsert({
    where: { id },
    create: { id, count: 1, expiresAt: new Date((bucket + 2) * windowMs) },
    update: { count: { increment: 1 } },
  });
  return row.count <= limit;
}

export async function assertTeamAssignee(
  teamId: string,
  userId: string | null | undefined,
  dataroomId?: string,
) {
  if (!userId) return;
  const member = await prisma.userTeam.findUnique({
    where: { userId_teamId: { userId, teamId } },
  });
  if (!member || member.status !== "ACTIVE" || member.blockedAt) {
    throw new IntelligenceError(
      400,
      "Choose an active member of this workspace.",
    );
  }
  if (member.role === "DATAROOM_MEMBER") {
    if (
      !dataroomId ||
      !(await prisma.userDataroom.findFirst({
        where: { userId, dataroomId, teamId },
      }))
    ) {
      throw new IntelligenceError(
        400,
        "The assignee does not have access to this data room.",
      );
    }
  }
}

export function requireManager(role: string) {
  if (role !== "ADMIN" && role !== "MANAGER") {
    throw new IntelligenceError(
      403,
      "A workspace administrator or manager must approve this change.",
    );
  }
}
