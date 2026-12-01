export function getPartnerPortalUrl(): string | null {
  const configuredUrl = process.env.NEXT_PUBLIC_DUB_PARTNER_PORTAL_URL;
  if (!configuredUrl) return null;
  try {
    const url = new URL(configuredUrl);
    return url.protocol === "https:" && !url.username && !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}

export function isReferralsEnabled() {
  return getPartnerPortalUrl() !== null;
}
