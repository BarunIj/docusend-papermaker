import { tenant } from "@teamhanko/passkeys-next-auth-provider";

const apiKey = process.env.HANKO_API_KEY?.trim();
const tenantId = process.env.NEXT_PUBLIC_HANKO_TENANT_ID?.trim();

const hanko = apiKey && tenantId ? tenant({ apiKey, tenantId }) : null;

export default hanko;
