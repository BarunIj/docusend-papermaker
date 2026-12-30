"use client";
import {
  action,
  card,
  field,
  useTool,
} from "@/components/workspace-operations/useTool";

type Score = {
  id: string;
  roomId: string;
  status: string;
  version: number;
  coveragePct: number | null;
  report: null | {
    sector: string;
    revision: number;
    summary: { confirmed: number; total: number };
    items: {
      title: string;
      requirement: string;
      status: string;
      evidence: { index: string; name: string; number: number }[];
    }[];
  };
};
export default function Panel({ teamId }: { teamId: string }) {
  const { data, status, send, busy } = useTool<{
    rooms: { id: string; name: string }[];
    scores: Score[];
  }>(teamId, "ma-readiness-scorer");
  return (
    <div className="space-y-4">
      <p>
        Compare current files against the saved room checklist. A suggested
        match still needs human confirmation.
      </p>
      {status}
      {data &&
        (data.rooms.length ? (
          <form
            className={card}
            onSubmit={(e) => {
              e.preventDefault();
              send({ roomId: new FormData(e.currentTarget).get("room") });
            }}
          >
            <label>
              Data room
              <select className={field} aria-label="Data room" name="room">
                {data.rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </label>
            <button disabled={busy} className={action}>
              Score room
            </button>
          </form>
        ) : (
          <p>No rooms available.</p>
        ))}
      {data?.scores.map((s) => (
        <article key={s.id} className={card}>
          <h2 className="font-semibold">
            {data.rooms.find((r) => r.id === s.roomId)?.name} · {s.status}
          </h2>
          {s.report ? (
            <>
              <p>
                {s.coveragePct}% coverage · {s.report.summary.confirmed} of{" "}
                {s.report.summary.total} confirmed
              </p>
              <p>
                {s.report.sector} · Checklist revision {s.report.revision}
              </p>
              <ul className="space-y-2">
                {s.report.items.map((item, i) => (
                  <li key={i}>
                    {item.title} · {item.requirement} · {item.status}
                    {item.evidence.map((e) => (
                      <p className="text-sm" key={e.index}>
                        {e.index} {e.name} · v{e.number}
                      </p>
                    ))}
                  </li>
                ))}
              </ul>
              {s.status === "SCORED" && (
                <button
                  disabled={busy}
                  className={action}
                  onClick={() =>
                    send({ id: s.id, version: s.version }, "PATCH")
                  }
                >
                  Mark reviewed
                </button>
              )}
            </>
          ) : (
            <p>The checklist or files changed. Score the room again.</p>
          )}
          <a
            className="underline"
            href={"/datarooms/" + s.roomId + "/readiness"}
          >
            Edit room checklist
          </a>
          <button
            className={action}
            disabled={busy}
            onClick={() => send({ id: s.id, version: s.version }, "DELETE")}
          >
            Archive score
          </button>
        </article>
      ))}
    </div>
  );
}
