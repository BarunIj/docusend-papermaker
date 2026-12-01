import { Redis } from "@upstash/redis/cloudflare";

const DOMAIN_REDIRECT_PREFIX = "domain:redirect";
let domainRedis: Redis | undefined;

function getDomainRedis() {
  if (domainRedis) return domainRedis;
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  domainRedis = new Redis({ url, token });
  return domainRedis;
}

const PLANS_WITH_REDIRECTS = new Set([
  "business",
  "datarooms",
  "datarooms-plus",
  "datarooms-premium",
  "datarooms-unlimited",
]);

export function planSupportsRedirects(plan: string): boolean {
  const normalized = plan.replace("+old", "");
  return PLANS_WITH_REDIRECTS.has(normalized);
}

export function getRedisKey(domain: string): string {
  return `${DOMAIN_REDIRECT_PREFIX}:${domain.toLowerCase()}`;
}

export async function getDomainRedirectUrl(
  domain: string,
): Promise<string | null> {
  return (await getDomainRedis()?.get<string>(getRedisKey(domain))) ?? null;
}

export async function setDomainRedirectUrl(
  domain: string,
  redirectUrl: string | null,
): Promise<void> {
  const key = getRedisKey(domain);
  const redis = getDomainRedis();
  if (!redis) throw new Error("Domain redirects require Redis configuration");
  if (redirectUrl) {
    await redis.set(key, redirectUrl);
  } else {
    await redis.del(key);
  }
}

export async function deleteDomainRedirectUrl(domain: string): Promise<void> {
  await getDomainRedis()?.del(getRedisKey(domain));
}
