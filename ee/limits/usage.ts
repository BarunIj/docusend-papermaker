export const resourceNames = {
  documents: "documents",
  links: "links",
  users: "seats",
  datarooms: "data rooms",
  domains: "custom domains",
} as const;
export type Resource = keyof typeof resourceNames;

export function hasCapacity(used?: number, limit?: number | null) {
  return limit == null || (used ?? 0) < limit;
}

// PostgreSQL enforces the same cap for nested writes, imports, and concurrent
// requests. Expose only the allowlisted resource, never the database error.
export function capacityError(error: unknown) {
  if (!(error instanceof Error)) return null;
  const match =
    /WORKSPACE_LIMIT:(documents|links|users|datarooms|domains)\b/.exec(
      error.message,
    );
  if (!match) return null;
  const resource = match[1] as Resource;
  return {
    code: "plan_limit",
    resource,
    error:
      "Your plan has no more capacity for " +
      resourceNames[resource] +
      ". Free up space or upgrade your plan.",
    upgradeUrl: "/settings/billing/upgrade",
  };
}
