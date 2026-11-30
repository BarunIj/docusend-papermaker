function normalizedEmail(email?: string | null) {
  const normalized = email?.trim().toLowerCase();
  return normalized && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)
    ? normalized
    : null;
}

/** Identity is established per session; a viewer record cannot verify other visits. */
export function verifiedIdentity(
  view: {
    verified: boolean;
    viewerEmail: string | null;
    viewer?: { email: string; teamId: string } | null;
  },
  teamId: string,
) {
  if (!view.verified || (view.viewer && view.viewer.teamId !== teamId))
    return null;
  const email = normalizedEmail(view.viewerEmail);
  if (!email) return null;
  if (view.viewer && normalizedEmail(view.viewer.email) !== email) return null;
  return email;
}
