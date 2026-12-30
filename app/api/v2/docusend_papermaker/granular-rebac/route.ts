import { read, write } from "@/lib/granular-rebac/operations";
import { workspaceEndpoint } from "@/lib/workspace-operations/endpoint";

export const dynamic = "force-dynamic";
const run = workspaceEndpoint({
  feature: "granular-rebac",
  contract: 1,
  readers: ["ADMIN"],
  writers: ["ADMIN"],
  read,
  write,
});
// A failed policy lookup must never be interpreted as an empty allow-list
// or as acknowledgement of a write. Preserve the request's trace ID.
async function operation(request: Request) {
  const response = await run(request);
  if (response.status !== 503) return response;
  const { error } = await response.json();
  return Response.json(
    {
      error: {
        code: "OWN03_PROVIDER_UNAVAILABLE",
        retryable: true,
        degraded_fallback_used: true,
        correlation_id: error.correlation_id,
      },
      fallback: { canView: false, canDownload: false },
    },
    {
      status: 503,
      headers: {
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        "retry-after": "15",
      },
    },
  );
}
export { operation as POST, operation as PATCH, operation as DELETE };

export async function GET(request: Request) {
  const first = await operation(request);
  if (
    !first.ok ||
    !new URL(request.url).searchParams.has("delivery") ||
    request.headers.get("accept") !== "text/event-stream"
  )
    return first;
  const encode = new TextEncoder();
  let next: Response | undefined = first;
  let turns = 0,
    cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!next)
        await new Promise<void>((resolve) => setTimeout(resolve, 1000));
      if (cancelled) return;
      if (request.signal.aborted) {
        controller.close();
        return;
      }
      // Repeat the team membership and budget check for every event.
      const current = next ?? (await operation(request));
      next = undefined;
      if (cancelled) return;
      if (!current.ok || request.signal.aborted) {
        controller.close();
        return;
      }
      const data = await current.json();
      if (cancelled) return;
      if (request.signal.aborted) {
        controller.close();
        return;
      }
      controller.enqueue(
        encode.encode(
          "event: delivery\ndata: " + JSON.stringify(data) + "\n\n",
        ),
      );
      if (["delivered", "dead"].includes(data.status) || ++turns >= 6)
        controller.close();
    },
    cancel() {
      cancelled = true;
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "private, no-store",
      "x-accel-buffering": "no",
    },
  });
}
