"use client";

import React, { useCallback, useEffect, useState } from "react";

interface PlatformBindingRow {
  id: string;
  platformId: string;
  bindingStatus: string;
  zedToken: string | null;
  hopOverheadMs: number;
  version: number;
}

export function PlatformIntegrationPanel({ teamId }: { teamId: string }) {
  const [items, setItems] = useState<PlatformBindingRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [degraded, setDegraded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [platformId, setPlatformId] = useState("P2_SIGNET_DOCUMENT_CLOUD");
  const [peerReachable, setPeerReachable] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const loadBindings = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/v2/docusend_papermaker/platform-integration?teamId=${encodeURIComponent(teamId)}`,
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
    void loadBindings();
  }, [loadBindings]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(
        "/api/v2/docusend_papermaker/platform-integration",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId,
            idempotencyKey: `plat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            platformId,
            zedToken: `zed_${Date.now()}`,
            hopOverheadMs: 14,
            peerReachable,
          }),
        },
      );
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error?.message ?? `Create failed (${res.status})`);
      } else {
        await loadBindings();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Create failed");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggleFallback(row: PlatformBindingRow) {
    setError(null);
    const nextStatus =
      row.bindingStatus === "CONNECTED" ? "STANDALONE_FALLBACK" : "CONNECTED";
    const res = await fetch(
      "/api/v2/docusend_papermaker/platform-integration",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          id: row.id,
          expectedVersion: row.version,
          bindingStatus: nextStatus,
        }),
      },
    );
    const data = await res.json();
    if (!res.ok) {
      setError(data?.error?.message ?? `Update failed (${res.status})`);
      return;
    }
    await loadBindings();
  }

  async function handleDelete(id: string) {
    setError(null);
    const res = await fetch(
      `/api/v2/docusend_papermaker/platform-integration?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(id)}`,
      { method: "DELETE" },
    );
    const data = await res.json();
    if (!res.ok) {
      setError(data?.error?.message ?? `Delete failed (${res.status})`);
      return;
    }
    await loadBindings();
  }

  return (
    <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            R35-F40 Final Platform Integration (P2 Signet Document Cloud)
          </h2>
          <p className="text-xs text-slate-500">
            Thin adapter SDK · &lt;25ms hop SLA · &lt;500ms standalone fallback
            guarantee
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadBindings()}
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
          Degraded mode active: running in standalone local mode.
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
        <label className="text-xs text-slate-700">
          Target Platform
          <select
            value={platformId}
            onChange={(e) => setPlatformId(e.target.value)}
            className="mt-1 block rounded border border-slate-300 px-2 py-1 text-sm"
          >
            <option value="P2_SIGNET_DOCUMENT_CLOUD">
              P2 Signet Document Cloud
            </option>
            <option value="P1_MERIDIAN_REVENUE_OS">
              P1 Meridian Revenue OS
            </option>
            <option value="P6_STRATAIQ_INTELLIGENCE_CLOUD">
              P6 StrataIQ Intelligence Cloud
            </option>
          </select>
        </label>
        <label className="flex items-center gap-2 text-xs text-slate-700">
          <input
            type="checkbox"
            checked={peerReachable}
            onChange={(e) => setPeerReachable(e.target.checked)}
          />
          Peer Reachable
        </label>
        <button
          type="submit"
          disabled={submitting}
          className="rounded bg-slate-900 px-4 py-1.5 text-sm font-medium text-white disabled:opacity-50"
        >
          {submitting ? "Binding..." : "Create Binding"}
        </button>
      </form>

      {loading ? (
        <p className="text-sm text-slate-500">Loading platform bindings...</p>
      ) : items.length === 0 ? (
        <p className="text-sm text-slate-500">
          No platform bindings registered for team {teamId}.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 text-slate-500">
              <tr>
                <th className="py-2 pr-3">Platform</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 pr-3">Hop Overhead</th>
                <th className="py-2 pr-3">ZedToken</th>
                <th className="py-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((row) => (
                <tr key={row.id}>
                  <td className="py-2 pr-3 font-mono">{row.platformId}</td>
                  <td className="py-2 pr-3">
                    {row.bindingStatus} (v{row.version})
                  </td>
                  <td className="py-2 pr-3">{row.hopOverheadMs}ms</td>
                  <td className="py-2 pr-3 font-mono">{row.zedToken ?? "—"}</td>
                  <td className="space-x-2 py-2">
                    <button
                      type="button"
                      onClick={() => void handleToggleFallback(row)}
                      className="rounded border border-slate-300 px-2 py-0.5 text-xs"
                    >
                      {row.bindingStatus === "CONNECTED"
                        ? "Fallback"
                        : "Connect"}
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
