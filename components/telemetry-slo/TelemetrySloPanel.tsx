"use client";
import {
  action,
  card,
  field,
  useTool,
} from "@/components/workspace-operations/useTool";

type Report = {
  id: string;
  version: number;
  serviceName: string;
  totalTraces: number;
  errorTraces: number;
  errorBudgetPct: number;
  p95LatencyMs: number;
  status: string;
  report: { start: string; end: string; units: number };
};
export default function Panel({ teamId }: { teamId: string }) {
  const { data, busy, send, status } = useTool<{
    services: string[];
    windows: Report[];
  }>(teamId, "telemetry-slo");
  return (
    <div className="space-y-4">
      <p>
        Measure server operations over the last hour. Errors consume the budget.
        Client input errors and retries do not add billable units.
      </p>
      {status}
      {data &&
        (data.services.length ? (
          <form
            className={card}
            onSubmit={(e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              send({
                schemaVersion: 1,
                serviceName: form.get("service"),
                windowMinutes: Number(form.get("minutes")),
                sloTargetPct: Number(form.get("target")),
              });
            }}
          >
            <label>
              Operation
              <select className={field} aria-label="Operation" name="service">
                {data.services.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            <label>
              Minutes
              <input
                className={field}
                required
                name="minutes"
                type="number"
                min="1"
                max="60"
                defaultValue="60"
              />
            </label>
            <label>
              Target availability (%)
              <input
                className={field}
                required
                type="number"
                min="90"
                max="99.999"
                name="target"
                step=".001"
                defaultValue="99.9"
              />
            </label>
            <button className={action} disabled={busy}>
              Measure window
            </button>
          </form>
        ) : (
          <p>No recent operations to measure.</p>
        ))}
      {data?.windows.map((w) => (
        <article className={card} key={w.id}>
          <h2 className="font-semibold">
            {w.serviceName} · {w.status}
          </h2>
          <p>
            {w.report.start} – {w.report.end}
          </p>
          <p>
            {w.totalTraces} requests · {w.errorTraces} errors · {w.report.units}{" "}
            writes
          </p>
          <p>
            95th percentile {w.p95LatencyMs} ms · {w.errorBudgetPct}% of error
            budget left
          </p>
          <a
            className="underline"
            download="workspace-spans.json"
            href={
              "data:application/json;charset=utf-8," +
              encodeURIComponent(JSON.stringify(w.report))
            }
          >
            Export measurements
          </a>
          <div className="flex flex-wrap gap-3">
            {w.status !== "REVIEWED" && (
              <button
                className={action}
                disabled={busy}
                onClick={() => send({ id: w.id, version: w.version }, "PATCH")}
              >
                Mark reviewed
              </button>
            )}
            <button
              disabled={busy}
              className={action}
              onClick={() => send({ id: w.id, version: w.version }, "DELETE")}
            >
              Archive window
            </button>
          </div>
        </article>
      ))}
    </div>
  );
}
