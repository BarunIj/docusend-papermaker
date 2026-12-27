"use client";
import { useEffect, useState } from "react";

import {
  action,
  card,
  field,
  useTool,
} from "@/components/workspace-operations/useTool";

type Data = {
  rooms: { name: string; id: string }[];
  categories: { id: number; name: string }[];
  reports: {
    id: string;
    roomId: string;
    version: number;
    status: string;
    fileCount: number;
    stale: boolean;
    entries: {
      file: string;
      name: string;
      category: number;
      position: number;
      confidence: number;
      manual: boolean;
    }[];
  }[];
};
export default function Panel({ teamId }: { teamId: string }) {
  const [room, setRoom] = useState(""),
    [auto, setAuto] = useState(false);
  const { data, status, busy, send } = useTool<Data>(
    teamId,
    "smart-folder-indexer",
  );
  const current = data?.reports[0];
  useEffect(() => {
    if (!busy && auto && current) {
      if (!current.stale && current.status === "INDEXING")
        send(
          { id: current.id, version: current.version, action: "next" },
          "PATCH",
        );
      else setAuto(false);
    }
  }, [auto, current, busy, send]);
  return (
    <section>
      {status}
      {data &&
        (data.rooms.length ? (
          <div className={card}>
            <label>
              Room
              <select
                className={field}
                value={room || data.rooms[0].id}
                onChange={(e) => setRoom(e.target.value)}
              >
                {data.rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </label>
            <p>
              Review a numbered index without moving or renaming source files.
              Unreadable or ambiguous content goes to General for review.
            </p>
            <button
              className={action}
              disabled={busy || auto}
              onClick={() => {
                setAuto(true);
                send({ roomId: room || data.rooms[0].id });
              }}
            >
              Build index
            </button>
            {auto && (
              <button onClick={() => setAuto(false)}>
                Pause after this batch
              </button>
            )}
          </div>
        ) : (
          <p>No rooms available.</p>
        ))}
      {data?.reports.map((r) => {
        const change = (values: object) =>
          send({ id: r.id, version: r.version, ...values }, "PATCH");
        return (
          <article key={r.id} className={card}>
            <h2>
              {data.rooms.find((d) => d.id === r.roomId)?.name} · {r.status}
            </h2>
            {r.stale ? (
              <p>Room changed. Build a new index.</p>
            ) : (
              <>
                <p>
                  {r.entries.length} of {r.fileCount} indexed
                </p>
                {r.entries.map((e) => (
                  <div
                    key={e.file}
                    className="min-w-0 break-words border-t pt-2"
                  >
                    <p>
                      {e.category}.1.{e.position} · {e.name}
                    </p>
                    <p>
                      {e.manual
                        ? "Manually assigned"
                        : e.confidence + "% confidence"}
                    </p>
                    {r.status === "PENDING_REVIEW" ? (
                      <label>
                        Category for {e.name}
                        <select
                          disabled={busy}
                          className={field}
                          value={e.category}
                          onChange={(ev) =>
                            change({
                              action: "assign",
                              file: e.file,
                              category: Number(ev.target.value),
                            })
                          }
                        >
                          {data.categories.map((c) => (
                            <option value={c.id} key={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : (
                      <p>
                        {data.categories.find((c) => c.id === e.category)?.name}
                      </p>
                    )}
                  </div>
                ))}
                {r.status === "INDEXING" && !auto && (
                  <button
                    disabled={busy}
                    className={action}
                    onClick={() => change({ action: "next" })}
                  >
                    Continue batch
                  </button>
                )}
                {r.status === "PENDING_REVIEW" && (
                  <button
                    disabled={busy}
                    className={action}
                    onClick={() => change({ action: "approve" })}
                  >
                    Approve index
                  </button>
                )}
              </>
            )}
            <button
              disabled={busy || auto}
              onClick={() => send({ id: r.id, version: r.version }, "DELETE")}
            >
              Discard index
            </button>
          </article>
        );
      })}
    </section>
  );
}
