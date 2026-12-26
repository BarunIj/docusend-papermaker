"use client";
import {
  action,
  card,
  field,
  useTool,
} from "@/components/workspace-operations/useTool";

type Data = {
  configured: boolean;
  links: { id: string; name: string | null }[];
  items: {
    id: string;
    subject: string;
    status: string;
    version: number;
    deliveries: { consumer: string; status: string; attempt: number }[];
  }[];
};
export default function Panel({ teamId }: { teamId: string; userId: string }) {
  const { data, busy, send, status } = useTool<Data>(
    teamId,
    "cloudevents-outbox",
  );
  return (
    <>
      {status}
      {data && (
        <div className="space-y-5">
          {!data.configured ? (
            <p>Configure a workflow receiver before publishing.</p>
          ) : !data.links.length ? (
            <p>Create a tracked document link first.</p>
          ) : (
            <form
              className={card}
              onSubmit={(e) => {
                e.preventDefault();
                send({ linkId: new FormData(e.currentTarget).get("link") });
              }}
            >
              <label>
                Tracked link
                <select className={field} name="link">
                  {data.links.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name || l.id}
                    </option>
                  ))}
                </select>
              </label>
              <button className={action} disabled={busy}>
                Queue publication
              </button>
            </form>
          )}
          <h2 className="text-lg font-semibold">Recent deliveries</h2>
          {!data.items.length && <p>No deliveries yet.</p>}
          {data.items.map((event) => (
            <article className={card} key={event.id}>
              <h3 className="font-medium">{event.subject}</h3>
              {event.deliveries.map((d) => (
                <p key={d.consumer}>
                  {d.consumer} · {d.status} · Attempts {d.attempt}
                </p>
              ))}
              {event.status === "DEAD_LETTER" && (
                <button
                  className={action}
                  disabled={busy}
                  onClick={() =>
                    send({ id: event.id, version: event.version }, "PATCH")
                  }
                >
                  Retry failed deliveries
                </button>
              )}
            </article>
          ))}
        </div>
      )}
    </>
  );
}
