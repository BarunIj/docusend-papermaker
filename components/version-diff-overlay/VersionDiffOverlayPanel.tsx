"use client";

import React, { useCallback, useEffect, useState } from "react";

interface VersionDiffRow {
  id: string;
  documentId: string;
  fromVersion: number;
  toVersion: number;
  renderLatencyMs: number;
  status: string;
  version: number;
}

export function VersionDiffOverlayPanel({ teamId }: { teamId: string }) {
  const [items, setItems] = useState<VersionDiffRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [degraded, setDegraded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [documentId, setDocumentId] = useState("doc_spa_agreement");
  const [fromVersion, setFromVersion] = useState(2);
  const [toVersion, setToVersion] = useState(3);
  const [submitting, setSubmitting] = useState(false);

  const loadOverlays = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/v2/docusend_papermaker/version-diff-overlay?teamId=${encodeURIComponent(teamId)}`,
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
    void loadOverlays();
  }, [loadOverlays]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(
        "/api/v2/docusend_papermaker/version-diff-overlay",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId,
            idempotencyKey: `diff-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            documentId,
            fromVersion,
            toVersion,
            renderLatencyMs: 420,
            structuralBlockAligned: true,
            deltas: [
              {
                page: 4,
                blockId: "clause-7-indemnity",
                changeType: "MODIFIED",
                summary: "Indemnity cap adjusted from 15% to 12% of EV",
                pixelDiffRatio: 0.14,
              },
            ],
          }),
        },
      );
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error?.message ?? `Create failed (${res.status})`);
      } else {
        await loadOverlays();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Create failed");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleReview(row: VersionDiffRow) {
    setError(null);
    const nextStatus = row.status === "REVIEWED" ? "ARCHIVED" : "REVIEWED";
    const res = await fetch(
      "/api/v2/docusend_papermaker/version-diff-overlay",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          id: row.id,
          expectedVersion: row.version,
          status: nextStatus,
        }),
      },
    );
    const data = await res.json();
    if (!res.ok) {
      setError(data?.error?.message ?? `Update failed (${res.status})`);
      return;
    }
    await loadOverlays();
  }

  async function handleDelete(id: string) {
    setError(null);
    const res = await fetch(
      `/api/v2/docusend_papermaker/version-diff-overlay?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(id)}`,
      { method: "DELETE" },
    );
    const data = await res.json();
    if (!res.ok) {
      setError(data?.error?.message ?? `Delete failed (${res.status})`);
      return;
    }
    await loadOverlays();
  }

  return (
    <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            R35-F50 Redline &amp; Version-Diff Visual Overlay
          </h2>
          <p className="text-xs text-slate-500">
            Structural block alignment · Pixel + semantic delta · &lt;1.5s diff
            render SLA
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadOverlays()}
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
          Degraded mode active: overlay rendering queued.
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
          Document ID
          <input
            type="text"
            value={documentId}
            onChange={(e) => setDocumentId(e.target.value)}
            required
            className="mt-1 block rounded border border-slate-300 px-2 py-1 text-sm"
          />
        </label>
        <label className="text-xs text-slate-700">
          From v
          <input
            type="number"
            min={1}
            value={fromVersion}
            onChange={(e) => setFromVersion(Number(e.target.value))}
            className="mt-1 block w-20 rounded border border-slate-300 px-2 py-1 text-sm"
          />
        </label>
        <label className="text-xs text-slate-700">
          To v
          <input
            type="number"
            min={2}
            value={toVersion}
            onChange={(e) => setToVersion(Number(e.target.value))}
            className="mt-1 block w-20 rounded border border-slate-300 px-2 py-1 text-sm"
          />
        </label>
        <button
          type="submit"
          disabled={submitting}
          className="rounded bg-slate-900 px-4 py-1.5 text-sm font-medium text-white disabled:opacity-50"
        >
          {submitting ? "Generating..." : "Generate Redline"}
        </button>
      </form>

      {loading ? (
        <p className="text-sm text-slate-500">Loading diff overlays...</p>
      ) : items.length === 0 ? (
        <p className="text-sm text-slate-500">
          No version diff overlays for team {teamId}.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 text-slate-500">
              <tr>
                <th className="py-2 pr-3">Document</th>
                <th className="py-2 pr-3">Versions</th>
                <th className="py-2 pr-3">Render Latency</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((row) => (
                <tr key={row.id}>
                  <td className="py-2 pr-3 font-mono">{row.documentId}</td>
                  <td className="py-2 pr-3">
                    v{row.fromVersion} -&gt; v{row.toVersion}
                  </td>
                  <td className="py-2 pr-3">{row.renderLatencyMs}ms</td>
                  <td className="py-2 pr-3">
                    {row.status} (v{row.version})
                  </td>
                  <td className="space-x-2 py-2">
                    <button
                      type="button"
                      onClick={() => void handleReview(row)}
                      className="rounded border border-slate-300 px-2 py-0.5 text-xs"
                    >
                      {row.status === "REVIEWED" ? "Archive" : "Mark Reviewed"}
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
