import { z } from "zod";

import prisma from "@/lib/prisma";

export const RestrictedTokenSubjectTypeSchema = z.enum(["user", "machine"]);

export function parseRestrictedTokenSubjectType(
  value: unknown,
): z.infer<typeof RestrictedTokenSubjectTypeSchema> {
  const parsed = RestrictedTokenSubjectTypeSchema.safeParse(value);
  // Older or invalid stored values must never acquire machine-key privileges.
  return parsed.success ? parsed.data : "user";
}

type RestrictedTokenOwner = {
  teamId: string;
  userId: string;
  subjectType: string;
  mode: string;
  expires: Date | null;
};

function getTokenOwnerMembership(teamId: string, userId: string) {
  return prisma.userTeam.findUnique({
    where: { userId_teamId: { userId, teamId } },
    select: { role: true, status: true, blockedAt: true },
  });
}

type LookupMembership = (
  teamId: string,
  userId: string,
) => Promise<{
  role: string;
  status: string;
  blockedAt: Date | null;
} | null>;

export async function canUseRestrictedToken(
  token: RestrictedTokenOwner,
  lookupMembership: LookupMembership = getTokenOwnerMembership,
): Promise<boolean> {
  if (
    token.mode !== "live" ||
    (token.expires !== null && token.expires.getTime() <= Date.now())
  ) {
    return false;
  }
  if (parseRestrictedTokenSubjectType(token.subjectType) === "machine") {
    return true;
  }

  const membership = await lookupMembership(token.teamId, token.userId);
  return Boolean(
    membership?.status === "ACTIVE" &&
    !membership.blockedAt &&
    ["ADMIN", "MANAGER", "MEMBER"].includes(membership.role),
  );
}

/**
 * Revoke credentials tied to this user's membership in the specified team.
 * Returning a Prisma operation lets the caller batch it with membership removal.
 */
export function revokeUserBoundTeamTokens(userId: string, teamId: string) {
  return prisma.restrictedToken.deleteMany({
    where: userBoundTokenRevocationWhere(userId, teamId),
  });
}

export function userBoundTokenRevocationWhere(userId: string, teamId: string) {
  return { userId, teamId, subjectType: { not: "machine" } };
}
