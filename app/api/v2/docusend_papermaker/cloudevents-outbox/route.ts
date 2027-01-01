import { read, write } from "@/lib/cloudevents-outbox/operations";
import { workspaceEndpoint } from "@/lib/workspace-operations/endpoint";

export const dynamic = "force-dynamic";
const run = workspaceEndpoint({
  contract: 1,
  feature: "cloudevents-outbox",
  read,
  write,
});
// Preserve the existing operation receipt contract. A rejected transaction
// never claims that its workflow event was queued.
async function operation(request: Request) {
  const response = await run(request);
  if (response.status !== 503) return response;
  const { error } = await response.json();
  return Response.json(
    {
      error: {
        code: "OWN05_PROVIDER_UNAVAILABLE",
        correlation_id: error.correlation_id,
        retryable: true,
        degraded_fallback_used: true,
      },
      fallback: { delivery: "UNCONFIRMED", retryWithSameKey: true },
    },
    {
      status: 503,
      headers: { "cache-control": "private, no-store", "retry-after": "15" },
    },
  );
}
export {
  operation as GET,
  operation as POST,
  operation as PATCH,
  operation as DELETE,
};
