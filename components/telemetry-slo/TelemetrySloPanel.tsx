"use client";

import React, { useCallback, useEffect, useState } from "react";

interface TelemetryWindowItem {
  id: string;
  serviceName: string;
  totalTraces: number;
  sampledTraces: number;
  errorTraces: number;
  p95LatencyMs: number;
  errorBudgetPct: number;
  status: string;
  version: number;
}

export interface TelemetrySloPanelProps {
  teamId: string;
  apiBase?: string;
}

export function TelemetrySloPanel({
  teamId,
  apiBase = "/api/v2/docusend_papermaker/telemetry-slo",
}: TelemetrySloPanelProps) {
  const [items, setItems] = useState<TelemetryWindowItem[]>([]);
  const [serviceName, setServiceName] = useState("signet-api");
  const [sloTargetPct, setSloTargetPct] = useState("99.9");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `${apiBase}?teamId=${encodeURIComponent(teamId)}`,
        {
          credentials: "include",
        },
      );
      const json = await res.json();
      if (!res.ok)
        throw new Error(json?.error?.message ?? "Failed to load SLO windows");
      setItems(Array.isArray(json.data) ? json.data : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unexpected error");
    } finally {
      setLoading(false);
    }
  }, [apiBase, teamId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const res = await fetch(`${apiBase}?teamId=${encodeURIComponent(teamId)}`, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        serviceName,
        sloTargetPct: Number(sloTargetPct),
        traces: [
          { traceId: `tr_${Date.now()}_1`, latencyMs: 120, isError: false },
          { traceId: `tr_${Date.now()}_2`, latencyMs: 850, isError: false },
        ],
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      setError(json?.error?.message ?? "Failed to ingest telemetry window");
      return;
    }
    await load();
  }

  async function onArchive(item: TelemetryWindowItem) {
    const res = await fetch(`${apiBase}?teamId=${encodeURIComponent(teamId)}`, {
      method: "PATCH",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: item.id,
        expectedVersion: item.version,
        status: "ARCHIVED",
      }),
    });
    if (!res.ok) {
      const json = await res.json();
      setError(json?.error?.message ?? "Failed to archive window");
      return;
    }
    await load();
  }

  async function onDelete(id: string) {
    const res = await fetch(
      `${apiBase}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(id)}`,
      { method: "DELETE", credentials: "include" },
    );
    if (!res.ok) {
      const json = await res.json();
      setError(json?.error?.message ?? "Failed to delete window");
      return;
    }
    await load();
  }

  return (
    <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-5">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-slate-900">
          R35-F11 Adaptive Telemetry &amp; SLO Windows
        </h2>
        <button
          type="button"
          onClick={() => void load()}
          className="rounded border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700"
        >
          Refresh
        </button>
      </div>
      {error && (
        <p role="alert" className="rounded bg-red-50 p-2 text-sm text-red-700">
          {error}
        </p>
      )}
      <form onSubmit={onSubmit} className="flex flex-wrap gap-3">
        <input
          value={serviceName}
          onChange={(e) => setServiceName(e.target.value)}
          placeholder="Service name"
          required
          className="rounded border border-slate-300 px-3 py-1.5 text-sm"
        />
        <input
          value={sloTargetPct}
          onChange={(e) => setSloTargetPct(e.target.value)}
          placeholder="SLO Target %"
          type="number"
          step="0.01"
          className="w-32 rounded border border-slate-300 px-3 py-1.5 text-sm"
        />
        <button
          type="submit"
          className="rounded bg-slate-900 px-4 py-1.5 text-sm font-medium text-white"
        >
          Ingest Sample Window
        </button>
      </form>
      {loading ? (
        <p className="text-sm text-slate-500">Loading SLO windows...</p>
      ) : items.length === 0 ? (
        <p className="text-sm text-slate-500">
          No telemetry SLO windows recorded yet.
        </p>
      ) : (
        <ul className="divide-y divide-slate-200">
          {items.map((item) => (
            <li
              key={item.id}
              className="flex items-start justify-between gap-4 py-3"
            >
              <div className="space-y-1">
                <p className="text-sm font-medium text-slate-900">
                  {item.serviceName}
                </p>
                <p className="text-xs text-slate-600">
                  Sampled {item.sampledTraces}/{item.totalTraces} · Errors:{" "}
                  {item.errorTraces} · P95: {item.p95LatencyMs}ms · Budget:{" "}
                  {item.errorBudgetPct}%
                </p>
                <p className="text-xs text-slate-500">
                  Status: {item.status} · v{item.version}
                </p>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => void onArchive(item)}
                  className="rounded border border-slate-300 px-2 py-1 text-xs"
                >
                  Archive
                </button>
                <button
                  type="button"
                  onClick={() => void onDelete(item.id)}
                  className="rounded border border-red-300 px-2 py-1 text-xs text-red-700"
                >
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default TelemetrySloPanel;
