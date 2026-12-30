"use client";
import {
  action,
  card,
  field,
  useTool,
} from "@/components/workspace-operations/useTool";

type Report = {
  id: string;
  name: string;
  version: number;
  stale: boolean;
  pages: { pageNumber: number; readers: number; dwellMs: number }[];
};
export default function Panel({ teamId }: { teamId: string }) {
  const { data, status, send, busy } = useTool<{
    documents: { id: string; name: string }[];
    reports: Report[];
  }>(teamId, "tracked-page-by-page-investor-analytics");
  return (
    <div className="space-y-4">
      <p>
        Last 30 days · Verified external readers only. Each page needs at least
        three distinct readers. Overlapping intervals count once.
      </p>
      {status}
      {data &&
        (data.documents.length ? (
          <form
            className={card}
            onSubmit={(e) => {
              e.preventDefault();
              send({ attachmentId: new FormData(e.currentTarget).get("file") });
            }}
          >
            <label>
              Room PDF
              <select className={field} name="file" aria-label="Room PDF">
                {data.documents.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </label>
            <button disabled={busy} className={action}>
              Measure reading
            </button>
          </form>
        ) : (
          <p>No eligible PDFs.</p>
        ))}
      {data?.reports.map((r) => (
        <article className={card} key={r.id}>
          <h2 className="font-semibold">
            {r.name} · Revision {r.version}
          </h2>
          {r.stale ? (
            <p>Reading activity changed. Recalculate to see current results.</p>
          ) : (
            r.pages.map((p) => (
              <div key={p.pageNumber}>
                <p>
                  Page {p.pageNumber} · {p.readers} readers ·{" "}
                  {(p.dwellMs / 1000).toFixed(1)} s
                </p>
                <meter
                  className="w-full"
                  aria-label={"Active seconds on page " + p.pageNumber}
                  max={Math.max(...r.pages.map((a) => a.dwellMs / 1000))}
                  value={p.dwellMs / 1000}
                />
              </div>
            ))
          )}
          <button
            className={action}
            disabled={busy}
            onClick={() => send({ id: r.id, version: r.version }, "PATCH")}
          >
            Recalculate
          </button>
          <button
            className={action}
            disabled={busy}
            onClick={() => send({ id: r.id, version: r.version }, "DELETE")}
          >
            Archive report
          </button>
        </article>
      ))}
    </div>
  );
}
