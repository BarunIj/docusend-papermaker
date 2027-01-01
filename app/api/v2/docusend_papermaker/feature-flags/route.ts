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
    response.status !== 503 ||
    request.method !== "GET" ||
    !new URL(request.url).searchParams.has("flagKey")
  )
    return response;
  const { error } = await response.json();
  const headers = new Headers(response.headers);
  headers.set("retry-after", "15");
  return Response.json(
    {
      error: { ...error, degraded_fallback_used: true },
      fallback: { treatment: false },
    },
    { status: 503, headers },
  );
}
export {
  operation as GET,
  operation as POST,
  operation as PATCH,
  operation as DELETE,
};
