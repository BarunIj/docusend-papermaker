"use client";
import {
  action,
  card,
  field,
  group,
  useTool,
} from "@/components/workspace-operations/useTool";

type Data = {
  documents: { id: string; name: string; roomId: string }[];
  stages: string[];
  sectors: string[];
  minimum: number;
  contributions: {
    name: string;
    id: string;
    roomId: string;
    version: number;
    stale: boolean;
    sector: string;
    fundingStage: string;
  }[];
  benchmarks: {
    sector: string;
    fundingStage: string;
    sampleSizeK: number;
    medianSlideCount: number;
    medianDwellSeconds: number;
    p75DwellSeconds: number;
    closeRatePct: number;
    closedBaseline: {
      sampleSizeK: number;
      medianSlideCount: number;
      medianDwellSeconds: number;
    } | null;
  }[];
};
export default function Panel({ teamId }: { teamId: string }) {
  const { data, send, busy, status } = useTool<Data>(
    teamId,
    "portfolio-benchmark",
  );
  const available =
    data?.documents.filter(
      (d) => !data.contributions.some((r) => r.roomId === d.roomId),
    ) ?? [];
  return (
    <section>
      {status}
      {data && (
        <>
          <p>
            Workspace only. Opt in one deck per room. Pages need three external
            readers in the past 30 days. A comparison requires {data.minimum}{" "}
            eligible rooms in the same stage and sector.
          </p>
          {!available.length ? (
            !data.contributions.length && <p>No eligible PDF decks.</p>
          ) : (
            <form
              className={card}
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                send({
                  attachmentId: f.get("file"),
                  fundingStage: f.get("stage"),
                  sector: f.get("sector"),
                  closed: f.has("closed"),
                });
              }}
            >
              <label>
                Deck
                <select className={field} name="file">
                  {available.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </label>
              <div className={group}>
                <label>
                  Funding stage
                  <select className={field} name="stage">
                    {data.stages.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Sector
                  <select className={field} name="sector">
                    {data.sectors.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </label>
              </div>
              <label>
                <input type="checkbox" name="closed" /> Deal closed
              </label>
              <button disabled={busy} className={action}>
                Include room
              </button>
            </form>
          )}
          {!data.benchmarks.length && (
            <p>Comparison hidden until 20 eligible rooms.</p>
          )}
          {data.benchmarks.map((b) => (
            <article className={card} key={b.fundingStage + b.sector}>
              <h2>
                {b.fundingStage} · {b.sector} · {b.sampleSizeK} rooms
              </h2>
              <p>Median deck length {b.medianSlideCount} slides</p>
              <p>
                Reading time per deck · Median {b.medianDwellSeconds} s · 75th
                percentile {b.p75DwellSeconds} s
              </p>
              <p>Reported closed {b.closeRatePct}%</p>
              {b.closedBaseline ? (
                <p>
                  Closed deals · {b.closedBaseline.sampleSizeK} rooms · Median{" "}
                  {b.closedBaseline.medianSlideCount} slides and{" "}
                  {b.closedBaseline.medianDwellSeconds} s
                </p>
              ) : (
                <p>
                  Closed-deal comparison requires {data.minimum} closed rooms.
                </p>
              )}
            </article>
          ))}
          {data.contributions.map((c) => (
            <div className={card} key={c.id}>
              <h3>
                {c.name} · {c.fundingStage} · {c.sector}
              </h3>
              {c.stale && (
                <p>Source changed. Review the deck before refreshing.</p>
              )}
              <button
                disabled={busy}
                className={action}
                onClick={() => send({ id: c.id, version: c.version }, "PATCH")}
              >
                Refresh contribution
              </button>
              <button
                disabled={busy}
                onClick={() => send({ id: c.id, version: c.version }, "DELETE")}
              >
                Withdraw room
              </button>
            </div>
          ))}
        </>
      )}
    </section>
  );
}
