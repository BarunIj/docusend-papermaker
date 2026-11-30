import { timingSafeEqual } from "node:crypto";

/** No development-mode bypass: scheduled intelligence reads confidential workspaces. */
export function authorizeIntelligenceCron(
  authorization: string | null,
  secret: string | undefined,
) {
  if (!secret || !authorization?.startsWith("Bearer ")) return false;
  const expected = Buffer.from(secret);
  const actual = Buffer.from(authorization.slice(7));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
