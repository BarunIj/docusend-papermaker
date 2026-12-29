"use client";

import React, { useCallback, useEffect, useState } from "react";

interface PerfRunRow {
  id: string;
  routeKey: string;
  cacheStrategy: string;
  baselineP95Ms: number;
  optimizedP95Ms: number;
  reductionPct: number;
  cacheHitRatio: number;
  status: string;
  version: number;
}

export function PerfBenchmarksPanel({ teamId }: { teamId: string }) {
  const [items, setItems] = useState<PerfRunRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [degraded, setDegraded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [routeKey, setRouteKey] = useState("/api/v2/documents");
  const [cacheStrategy, setCacheStrategy] = useState("SINGLEFLIGHT_LRU");
  const [baselineP95Ms, setBaselineP95Ms] = useState("420");
  const [optimizedP95Ms, setOptimizedP95Ms] = useState("180");
  const [submitting, setSubmitting] = useState(false);

  const loadRuns = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/v2/docusend_papermaker/perf-benchmarks?teamId=${encodeURIComponent(teamId)}`,
        { cache: "no-store" },
      );
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error?.message ?? `Request failed (${res.status})`);
        setItems([]);
      } else {
        setItems(Array.isArray(data.items) ? data.items : []);
        setDegraded(Boolean(data.degraded));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error");
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadRuns();
  }, [loadRuns]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/v2/docusend_papermaker/perf-benchmarks", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          idempotencyKey: `perf-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          routeKey,
          cacheStrategy,
          baselineP95Ms: Number(baselineP95Ms),
          optimizedP95Ms: Number(optimizedP95Ms),
          cacheHitRatio: 0.91,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error?.message ?? `Create failed (${res.status})`);
      } else {
        await loadRuns();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Create failed");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleVerify(row: PerfRunRow) {
    setError(null);
    const res = await fetch("/api/v2/docusend_papermaker/perf-benchmarks", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        teamId,
        id: row.id,
        expectedVersion: row.version,
        status: "VERIFIED",
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data?.error?.message ?? `Update failed (${res.status})`);
      return;
    }
    await loadRuns();
  }

  async function handleDelete(id: string) {
    setError(null);
    const res = await fetch(
      `/api/v2/docusend_papermaker/perf-benchmarks?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(id)}`,
      { method: "DELETE" },
    );
    const data = await res.json();
    if (!res.ok) {
      setError(data?.error?.message ?? `Delete failed (${res.status})`);
      return;
    }
    await loadRuns();
  }

  return (
    <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            R35-F21 Edge Caching, Streaming &amp; Latency Optimization
          </h2>
          <p className="text-xs text-slate-500">
            Singleflight coalescing · Adaptive LRU · Target SLA: &ge;40% P95
            latency reduction
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadRuns()}
          className="rounded border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          Refresh
        </button>
      </div>

      {degraded && (
        <div
          role="status"
          className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800"
        >
          Degraded mode active: circuit breaker observed elevated errors.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700"
        >
          {error}
        </div>
      )}

      <form
        onSubmit={(e) => void handleCreate(e)}
        className="flex flex-wrap items-end gap-3"
      >
        <label className="flex-1 text-xs text-slate-700">
          Route Key
          <input
            type="text"
            value={routeKey}
            onChange={(e) => setRouteKey(e.target.value)}
            className="mt-1 block w-full rounded border border-slate-300 px-2 py-1 text-sm"
          />
        </label>
        <label className="text-xs text-slate-700">
          Strategy
          <select
            value={cacheStrategy}
            onChange={(e) => setCacheStrategy(e.target.value)}
            className="mt-1 block rounded border border-slate-300 px-2 py-1 text-sm"
          >
            <option value="SINGLEFLIGHT_LRU">Singleflight LRU</option>
            <option value="EDGE_STALE_WHILE_REVALIDATE">Edge SWR</option>
            <option value="REDIS_READ_THROUGH">Redis Read-Through</option>
            <option value="STREAMING_CHUNKED">Streaming Chunked</option>
          </select>
        </label>
        <label className="w-28 text-xs text-slate-700">
          Baseline P95 (ms)
          <input
            type="number"
            value={baselineP95Ms}
            onChange={(e) => setBaselineP95Ms(e.target.value)}
            className="mt-1 block w-full rounded border border-slate-300 px-2 py-1 text-sm"
          />
        </label>
        <label className="w-28 text-xs text-slate-700">
          Optimized P95 (ms)
          <input
            type="number"
            value={optimizedP95Ms}
            onChange={(e) => setOptimizedP95Ms(e.target.value)}
            className="mt-1 block w-full rounded border border-slate-300 px-2 py-1 text-sm"
          />
        </label>
        <button
          type="submit"
          disabled={submitting}
          className="rounded bg-slate-900 px-4 py-1.5 text-sm font-medium text-white disabled:opacity-50"
        >
          {submitting ? "Recording..." : "Record Run"}
        </button>
      </form>

      {loading ? (
        <p className="text-sm text-slate-500">Loading benchmark runs...</p>
      ) : items.length === 0 ? (
        <p className="text-sm text-slate-500">
          No benchmark runs recorded for team {teamId}.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 text-slate-500">
              <tr>
                <th className="py-2 pr-3">Route</th>
                <th className="py-2 pr-3">Strategy</th>
                <th className="py-2 pr-3">Baseline → Opt</th>
                <th className="py-2 pr-3">Reduction</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((row) => (
                <tr key={row.id}>
                  <td className="py-2 pr-3 font-mono">{row.routeKey}</td>
                  <td className="py-2 pr-3">{row.cacheStrategy}</td>
                  <td className="py-2 pr-3">
                    {row.baselineP95Ms}ms → {row.optimizedP95Ms}ms
                  </td>
                  <td className="py-2 pr-3">{row.reductionPct}%</td>
                  <td className="py-2 pr-3">
                    {row.status} (v{row.version})
                  </td>
                  <td className="space-x-2 py-2">
                    <button
                      type="button"
                      onClick={() => void handleVerify(row)}
                      disabled={row.status === "VERIFIED"}
                      className="rounded border border-slate-300 px-2 py-0.5 text-xs disabled:opacity-40"
                    >
                      Verify
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(row.id)}
                      className="rounded border border-red-300 px-2 py-0.5 text-xs text-red-700"
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
