"use client";

import React, { useCallback, useEffect, useState } from "react";

interface GhostBuyerRow {
  id: string;
  dataroomId: string;
  asnConfidence: number;
  alertLatencyMin: number;
  status: string;
  version: number;
}

export function GhostBuyerAlertPanel({ teamId }: { teamId: string }) {
  const [items, setItems] = useState<GhostBuyerRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [degraded, setDegraded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dataroomId, setDataroomId] = useState("dr_series_b");
  const [asnConfidence, setAsnConfidence] = useState(0.88);
  const [isKnownVpnAsn, setIsKnownVpnAsn] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const loadAlerts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/v2/docusend_papermaker/ghost-buyer-alert?teamId=${encodeURIComponent(teamId)}`,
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
    void loadAlerts();
  }, [loadAlerts]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/v2/docusend_papermaker/ghost-buyer-alert", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          idempotencyKey: `ghost-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          dataroomId,
          asnConfidence,
          isKnownVpnAsn,
          distinctForwardDevices: 3,
          alertLatencyMin: 4,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error?.message ?? `Create failed (${res.status})`);
      } else {
        await loadAlerts();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Create failed");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleAcknowledge(row: GhostBuyerRow) {
    setError(null);
    const nextStatus =
      row.status === "ACKNOWLEDGED" ? "DISMISSED" : "ACKNOWLEDGED";
    const res = await fetch("/api/v2/docusend_papermaker/ghost-buyer-alert", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        teamId,
        id: row.id,
        expectedVersion: row.version,
        status: nextStatus,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data?.error?.message ?? `Update failed (${res.status})`);
      return;
    }
    await loadAlerts();
  }

  async function handleDelete(id: string) {
    setError(null);
    const res = await fetch(
      `/api/v2/docusend_papermaker/ghost-buyer-alert?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(id)}`,
      { method: "DELETE" },
    );
    const data = await res.json();
    if (!res.ok) {
      setError(data?.error?.message ?? `Delete failed (${res.status})`);
      return;
    }
    await loadAlerts();
  }

  return (
    <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            R35-F45 Executive Diligence Digest &amp; Ghost-Buyer Alerts
          </h2>
          <p className="text-xs text-slate-500">
            Syndicate forwarding heuristics · ASN confidence &gt;= 0.75 ·
            &lt;15m alert SLA
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAlerts()}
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
          Degraded mode active: ghost-buyer alerts temporarily buffered.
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
          Dataroom ID
          <input
            type="text"
            value={dataroomId}
            onChange={(e) => setDataroomId(e.target.value)}
            required
            className="mt-1 block rounded border border-slate-300 px-2 py-1 text-sm"
          />
        </label>
        <label className="text-xs text-slate-700">
          ASN Confidence (0–1)
          <input
            type="number"
            min={0}
            max={1}
            step={0.05}
            value={asnConfidence}
            onChange={(e) => setAsnConfidence(Number(e.target.value))}
            className="mt-1 block w-28 rounded border border-slate-300 px-2 py-1 text-sm"
          />
        </label>
        <label className="flex items-center gap-2 text-xs text-slate-700">
          <input
            type="checkbox"
            checked={isKnownVpnAsn}
            onChange={(e) => setIsKnownVpnAsn(e.target.checked)}
          />
          Known VPN ASN
        </label>
        <button
          type="submit"
          disabled={submitting}
          className="rounded bg-slate-900 px-4 py-1.5 text-sm font-medium text-white disabled:opacity-50"
        >
          {submitting ? "Evaluating..." : "Record Alert"}
        </button>
      </form>

      {loading ? (
        <p className="text-sm text-slate-500">Loading ghost-buyer alerts...</p>
      ) : items.length === 0 ? (
        <p className="text-sm text-slate-500">
          No ghost-buyer alerts for team {teamId}.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 text-slate-500">
              <tr>
                <th className="py-2 pr-3">Dataroom</th>
                <th className="py-2 pr-3">ASN Confidence</th>
                <th className="py-2 pr-3">Latency</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((row) => (
                <tr key={row.id}>
                  <td className="py-2 pr-3 font-mono">{row.dataroomId}</td>
                  <td className="py-2 pr-3">{row.asnConfidence.toFixed(2)}</td>
                  <td className="py-2 pr-3">{row.alertLatencyMin}m</td>
                  <td className="py-2 pr-3">
                    {row.status} (v{row.version})
                  </td>
                  <td className="space-x-2 py-2">
                    <button
                      type="button"
                      onClick={() => void handleAcknowledge(row)}
                      className="rounded border border-slate-300 px-2 py-0.5 text-xs"
                    >
                      {row.status === "ACKNOWLEDGED"
                        ? "Dismiss"
                        : "Acknowledge"}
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
