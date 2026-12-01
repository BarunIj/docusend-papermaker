import { tenant } from "@teamhanko/passkeys-next-auth-provider";

export function getHankoTenant() {
  const apiKey = process.env.HANKO_API_KEY;
  const tenantId = process.env.NEXT_PUBLIC_HANKO_TENANT_ID;
  return apiKey && tenantId ? tenant({ apiKey, tenantId }) : null;
}

export function requireHankoTenant() {
  const hanko = getHankoTenant();
  if (!hanko) throw new Error("Passkey service is not configured");
  return hanko;
}
