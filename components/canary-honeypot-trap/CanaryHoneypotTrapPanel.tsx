"use client";

import React, { useCallback, useEffect, useState } from "react";

interface CanaryTrapRow {
  id: string;
  documentId: string;
  buyerId: string;
  fingerprintHash: string;
  status: string;
  version: number;
}

export function CanaryHoneypotTrapPanel({ teamId }: { teamId: string }) {
  const [items, setItems] = useState<CanaryTrapRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [degraded, setDegraded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [documentId, setDocumentId] = useState("doc_cim_confidential");
  const [buyerId, setBuyerId] = useState("buyer_apex_capital");
  const [submitting, setSubmitting] = useState(false);

  const loadTraps = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/v2/docusend_papermaker/canary-honeypot-trap?teamId=${encodeURIComponent(teamId)}`,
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
    void loadTraps();
  }, [loadTraps]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(
        "/api/v2/docusend_papermaker/canary-honeypot-trap",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId,
            idempotencyKey: `canary-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            documentId,
            buyerId,
            variantSlots: 4,
          }),
        },
      );
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error?.message ?? `Create failed (${res.status})`);
      } else {
        await loadTraps();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Create failed");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleFlagLeak(row: CanaryTrapRow) {
    setError(null);
    const nextStatus =
      row.status === "LEAK_DETECTED" ? "RETIRED" : "LEAK_DETECTED";
    const res = await fetch(
      "/api/v2/docusend_papermaker/canary-honeypot-trap",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          id: row.id,
          expectedVersion: row.version,
          status: nextStatus,
          leakSourceNote:
            nextStatus === "LEAK_DETECTED"
              ? "Matched external PDF micro-fingerprint"
              : "Retired after incident review",
        }),
      },
    );
    const data = await res.json();
    if (!res.ok) {
      setError(data?.error?.message ?? `Update failed (${res.status})`);
      return;
    }
    await loadTraps();
  }

  async function handleDelete(id: string) {
    setError(null);
    const res = await fetch(
      `/api/v2/docusend_papermaker/canary-honeypot-trap?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(id)}`,
      { method: "DELETE" },
    );
    const data = await res.json();
    if (!res.ok) {
      setError(data?.error?.message ?? `Delete failed (${res.status})`);
      return;
    }
    await loadTraps();
  }

  return (
    <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            R35-F60 Canary Honeypot Document &amp; Leak Trap
          </h2>
          <p className="text-xs text-slate-500">
            Per-buyer non-material micro-fingerprints · SHA-256 leak attribution
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadTraps()}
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
          Degraded mode active: OSINT leak matching queued.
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
          Buyer ID
          <input
            type="text"
            value={buyerId}
            onChange={(e) => setBuyerId(e.target.value)}
            required
            className="mt-1 block rounded border border-slate-300 px-2 py-1 text-sm"
          />
        </label>
        <button
          type="submit"
          disabled={submitting}
          className="rounded bg-slate-900 px-4 py-1.5 text-sm font-medium text-white disabled:opacity-50"
        >
          {submitting ? "Arming..." : "Arm Canary Trap"}
        </button>
      </form>

      {loading ? (
        <p className="text-sm text-slate-500">Loading canary traps...</p>
      ) : items.length === 0 ? (
        <p className="text-sm text-slate-500">
          No canary honeypot traps for team {teamId}.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 text-slate-500">
              <tr>
                <th className="py-2 pr-3">Document</th>
                <th className="py-2 pr-3">Buyer</th>
                <th className="py-2 pr-3">Fingerprint</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((row) => (
                <tr key={row.id}>
                  <td className="py-2 pr-3 font-mono">{row.documentId}</td>
                  <td className="py-2 pr-3 font-mono">{row.buyerId}</td>
                  <td className="py-2 pr-3 font-mono">
                    {row.fingerprintHash.slice(0, 12)}…
                  </td>
                  <td className="py-2 pr-3">
                    {row.status} (v{row.version})
                  </td>
                  <td className="space-x-2 py-2">
                    <button
                      type="button"
                      onClick={() => void handleFlagLeak(row)}
                      className="rounded border border-slate-300 px-2 py-0.5 text-xs"
                    >
                      {row.status === "LEAK_DETECTED" ? "Retire" : "Flag Leak"}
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
