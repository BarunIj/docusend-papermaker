"use client";
import { useState } from "react";

import {
  action,
  card,
  field,
  useTool,
} from "@/components/workspace-operations/useTool";

type Data = {
  rooms: { id: string; name: string }[];
  schedules: {
    roomId: string;
    nextRun: string;
    version: number;
    digest: {
      review: boolean;
      visitors: number;
      visits: number;
      asOf: string;
    } | null;
  }[];
};
export default function Panel({ teamId }: { teamId: string }) {
  const { data, status, send, busy } = useTool<Data>(
    teamId,
    "ghost-buyer-alert",
  );
  const [id, setId] = useState("");
  const choices = data?.rooms.filter(
    (r) => !data.schedules.some((s) => s.roomId === r.id),
  );
  const roomId = choices?.find((c) => c.id === id)?.id ?? choices?.[0]?.id;
  return (
    <section>
      {status}
      {data &&
        (!data.rooms.length ? (
          <p>No eligible rooms.</p>
        ) : (
          <>
            <p>
              Private activity summaries cover the previous 24 hours. Check
              forwarding signals before taking action. A matching network alone
              never triggers an alert.
            </p>
            {roomId && (
              <div className={card}>
                <label>
                  Room
                  <select
                    className={field}
                    value={roomId}
                    onChange={(e) => setId(e.target.value)}
                  >
                    {choices?.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  className={action}
                  disabled={busy}
                  onClick={() => send({ roomId })}
                >
                  Schedule digest
                </button>
              </div>
            )}
            {data.schedules.map((s) => (
              <article key={s.roomId} className={card}>
                <h2>
                  {data.rooms.find((r) => r.id === s.roomId)?.name} · Digest
                  enabled
                </h2>
                {s.digest ? (
                  <>
                    <p>
                      {s.digest.visitors} verified readers · {s.digest.visits}{" "}
                      visits
                    </p>
                    <p>
                      {s.digest.review
                        ? "Review possible forwarding"
                        : "No corroborated signal"}
                    </p>
                    <time>{s.digest.asOf}</time>
                  </>
                ) : (
                  <p>Waiting for three eligible readers or a fresh summary.</p>
                )}
                <p>Next check {new Date(s.nextRun).toLocaleString()}</p>
                <button
                  disabled={busy}
                  className={action}
                  onClick={() =>
                    send({ roomId: s.roomId, version: s.version }, "PATCH")
                  }
                >
                  Check now
                </button>
                <button
                  disabled={busy}
                  onClick={() =>
                    send({ roomId: s.roomId, version: s.version }, "DELETE")
                  }
                >
                  Stop digest
                </button>
              </article>
            ))}
          </>
        ))}
    </section>
  );
}
