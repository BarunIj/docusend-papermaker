export function getPostHogConfig() {
  const key = process.env.NEXT_PUBLIC_POSTHOG_KEY?.trim();
  if (!key) return null;

  const host = process.env.NEXT_PUBLIC_POSTHOG_HOST?.trim().replace(/\/+$/, "");

  return {
    key,
    host: host || "/ingest",
    captureHost: host || "https://eu.i.posthog.com",
  };
}
