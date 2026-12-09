export const PRESET_SCOPES = ["apis.all", "apis.read"] as const;

export const GRANULAR_SCOPES = [
  "documents.read",
  "documents.write",
  "links.read",
  "links.write",
  "datarooms.read",
  "datarooms.write",
  "analytics.read",
  "visitors.read",
] as const;

export type GranularScope = (typeof GRANULAR_SCOPES)[number];
type TokenScope = GranularScope | (typeof PRESET_SCOPES)[number];

const allowedScopes = new Set<string>([...PRESET_SCOPES, ...GRANULAR_SCOPES]);

export function normalizeTokenScopes(input: unknown): TokenScope[] | null {
  const values = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(/[\s,]+/).filter(Boolean)
      : [];

  if (!values.length) return null;

  const scopes = new Set<TokenScope>();
  for (const value of values) {
    if (typeof value !== "string") return null;
    // Existing clients can still explicitly request the old full-access preset.
    const scope = value === "full-access" ? "apis.all" : value;
    if (!allowedScopes.has(scope)) return null;
    scopes.add(scope as TokenScope);
  }

  if (scopes.has("apis.all")) return ["apis.all"];
  if (scopes.has("apis.read")) return ["apis.read"];
  return [...scopes];
}

export function tokenHasScope(
  input: string | null,
  required: GranularScope,
): boolean {
  const scopes = normalizeTokenScopes(input);
  if (!scopes) return false;
  if (scopes.includes("apis.all") || scopes.includes(required)) return true;
  if (!required.endsWith(".read")) return false;
  return (
    scopes.includes("apis.read") ||
    GRANULAR_SCOPES.some(
      (scope) =>
        scope === required.replace(/\.read$/, ".write") &&
        scopes.includes(scope),
    )
  );
}
