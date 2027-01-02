"use client";
import { useState } from "react";

import {
  action,
  card,
  field,
  useTool,
} from "@/components/workspace-operations/useTool";

type Ledger = {
  views: { id: string; viewedAt: string; dataroom: { name: string } }[];
  entries: {
    sequence: number;
    entryHash: string;
    payloadJson: { viewId: string };
  }[];
  checkpoint: string | null;
};
export default function Panel({ teamId }: { teamId: string; userId: string }) {
  const { data, busy, send, status, path } = useTool<Ledger>(
    teamId,
    "hash-chained-audit",
  );
  const [message, setMessage] = useState("");
  const available =
    data?.views.filter(
      (v) => !data.entries.some((e) => e.payloadJson.viewId === v.id),
    ) ?? [];
  async function verify(value: string) {
    setMessage("Verifying…");
    try {
      const res = await fetch(
        path + "&checkpoint=" + encodeURIComponent(value),
        { cache: "no-store" },
      );
      setMessage(
        res.ok && (await res.json()).verified
          ? "Checkpoint verified."
          : "Checkpoint could not be verified.",
      );
    } catch {
      setMessage("Connection interrupted. Try again.");
    }
  }
  return (
    <>
      {status}
      {data && (
        <div className="space-y-6">
          <p>
            Seal a recorded visit and its agreement evidence. Keep the exported
            checkpoint outside this workspace.
          </p>
          {available.length ? (
            <form
              className={card}
              onSubmit={(e) => {
                e.preventDefault();
                send({ viewId: new FormData(e.currentTarget).get("view") });
              }}
            >
              <label>
                Room visit
                <select name="view" className={field}>
                  {available.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.dataroom.name} · {v.viewedAt}
                    </option>
                  ))}
                </select>
              </label>
              <button disabled={busy} className={action}>
                Seal visit
              </button>
            </form>
          ) : (
            <p>No unsealed visits.</p>
          )}
          <form
            className={card}
            onSubmit={(e) => {
              e.preventDefault();
              void verify(
                String(new FormData(e.currentTarget).get("checkpoint")),
              );
            }}
          >
            <label>
              Retained checkpoint
              <input name="checkpoint" required className={field} />
            </label>
            <button className={action}>Verify checkpoint</button>
            <p role="status">{message}</p>
          </form>
          {data.checkpoint && (
            <section className={card}>
              <h2 className="font-semibold">
                Verified entries · {data.entries.length}
              </h2>
              <output className="break-all">{data.checkpoint}</output>
              <button
                className={action}
                onClick={() => {
                  const href = URL.createObjectURL(
                    new Blob(
                      [
                        JSON.stringify(
                          {
                            teamId,
                            checkpoint: data.checkpoint,
                            entries: data.entries,
                          },
                          null,
                          2,
                        ),
                      ],
                      { type: "application/json" },
                    ),
                  );
                  const a = document.createElement("a");
                  a.href = href;
                  a.download = "audit-history.json";
                  a.click();
                  setTimeout(() => URL.revokeObjectURL(href), 1000);
                }}
              >
                Download evidence
              </button>
              <ol>
                {data.entries
                  .slice(-20)
                  .reverse()
                  .map((e) => (
                    <li className="break-all border-t py-2" key={e.sequence}>
                      {e.sequence} · {e.entryHash}
                    </li>
                  ))}
              </ol>
            </section>
          )}
        </div>
      )}
    </>
  );
}
