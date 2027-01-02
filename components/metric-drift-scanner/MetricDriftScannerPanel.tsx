"use client";
import { useState } from "react";

import {
  action,
  card,
  field,
  group,
  useTool,
} from "@/components/workspace-operations/useTool";

type Fact = {
  name: string;
  version: number;
  text: string;
  location: string;
  rate: string;
  usd: string;
  box: number[];
};
type Data = {
  documents: { id: string; name: string; roomId: string }[];
  metrics: string[];
  reports: {
    id: string;
    version: number;
    metric: string;
    status: string;
    result: {
      left: Fact;
      right: Fact;
      source: string;
      asOf: string;
      pct: string | null;
      delta: string;
    } | null;
  }[];
};
export default function Panel({ teamId }: { teamId: string }) {
  const { data, status, busy, send } = useTool<Data>(
    teamId,
    "metric-drift-scanner",
  );
  const [first, setFirst] = useState(""),
    [second, setSecond] = useState(""),
    [metric, setMetric] = useState("ARR");
  const a = data?.documents.find((d) => d.id === first) ?? data?.documents[0];
  const candidates =
    data?.documents.filter((d) => d.id !== a?.id && d.roomId === a?.roomId) ??
    [];
  const b = candidates.find((d) => d.id === second) ?? candidates[0];
  return (
    <section>
      {status}
      {data &&
        (!a ? (
          <p>No comparable documents.</p>
        ) : (
          <div className={card}>
            <p>
              Each source needs one row with the metric, period, currency and
              value, such as ARR FY2025 EUR 2.4M.
            </p>
            <div className={group}>
              <label>
                Baseline
                <select
                  value={a.id}
                  onChange={(e) => setFirst(e.target.value)}
                  className={field}
                >
                  {data.documents.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Compare with
                <select
                  value={b?.id ?? ""}
                  onChange={(e) => setSecond(e.target.value)}
                  className={field}
                >
                  {candidates.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label>
              Metric
              <select
                className={field}
                value={metric}
                onChange={(e) => setMetric(e.target.value)}
              >
                {data.metrics.map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            </label>
            {!b && <p>Select a room with at least two sources.</p>}
            <button
              className={action}
              disabled={busy || !b}
              onClick={() => send({ first: a.id, second: b.id, metric })}
            >
              Compare metrics
            </button>
          </div>
        ))}
      {data?.reports.map((r) => (
        <article className={card} key={r.id}>
          <h2>
            {r.metric} · {r.status}
          </h2>
          {r.result ? (
            <>
              <p>
                Difference USD {r.result.delta} ·{" "}
                {r.result.pct === null
                  ? "No percentage for zero baseline"
                  : r.result.pct + "%"}
              </p>
              {[r.result.left, r.result.right].map((v, i) => (
                <div className="break-words" key={i}>
                  <p>
                    {v.name} · v{v.version} · {v.location}
                  </p>
                  <p>
                    {v.text} × {v.rate} → USD {v.usd}
                  </p>
                  {v.box.length > 0 && <p>PDF bounds {v.box.join(", ")}</p>}
                </div>
              ))}
              <p>
                Rate source {r.result.source} · {r.result.asOf}
              </p>
              <div className={group}>
                {["CONFIRMED", "DISMISSED"].map((decision, i) => (
                  <button
                    key={decision}
                    className={action}
                    disabled={busy}
                    onClick={() =>
                      send({ id: r.id, version: r.version, decision }, "PATCH")
                    }
                  >
                    {i ? "Dismiss" : "Confirm"}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <p>Rates or source changed. Compare again.</p>
          )}
          <button
            disabled={busy}
            onClick={() => send({ id: r.id, version: r.version }, "DELETE")}
          >
            Archive
          </button>
        </article>
      ))}
    </section>
  );
}
