import { read, write } from "@/lib/feature-flags/operations";
import { workspaceEndpoint } from "@/lib/workspace-operations/endpoint";

export const dynamic = "force-dynamic";
const run = workspaceEndpoint({
  contract: 1,
  feature: "feature-flags",
  read,
  write,
  readers: ["ADMIN", "MANAGER", "MEMBER"],
});
async function operation(request: Request) {
  const response = await run(request);
  if (
    (response.status !== 503 && response.status !== 409) ||
    request.method !== "GET" ||
    !new URL(request.url).searchParams.has("flagKey")
  )
    return response;
  const { error } = await response.clone().json();
  // A corrupt rule must not grant treatment or be retried as an outage.
  if (response.status === 409 && error.code !== "INVALID_RULE_SIGNATURE")
    return response;
  const headers = new Headers(response.headers);
  if (response.status === 503) headers.set("retry-after", "15");
  return Response.json(
    {
      error: { ...error, degraded_fallback_used: true },
      fallback: { treatment: false },
    },
    { status: response.status, headers },
  );
}
export {
  operation as GET,
  operation as POST,
  operation as PATCH,
  operation as DELETE,
};
