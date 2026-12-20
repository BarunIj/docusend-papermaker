"use client";

import React, { useCallback, useEffect, useState } from "react";

interface DealPortalSslRow {
  id: string;
  hostname: string;
  cnameTarget: string;
  tlsVersion: string;
  hstsEnabled: boolean;
  verifyLatencySec: number;
  status: string;
  version: number;
}

export function DealPortalCnameSslPanel({ teamId }: { teamId: string }) {
  const [items, setItems] = useState<DealPortalSslRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [degraded, setDegraded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hostname, setHostname] = useState("deals.acme-bank.example");
  const [observedCname, setObservedCname] = useState("edge.docusend.internal");
  const [submitting, setSubmitting] = useState(false);

  const loadPortals = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/v2/docusend_papermaker/deal-portal-cname-ssl?teamId=${encodeURIComponent(teamId)}`,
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
    void loadPortals();
  }, [loadPortals]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(
        "/api/v2/docusend_papermaker/deal-portal-cname-ssl",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId,
            idempotencyKey: `ssl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            hostname,
            cnameTarget: "edge.docusend.internal",
            observedCname: observedCname || undefined,
            verifyLatencySec: 32,
            hstsEnabled: true,
          }),
        },
      );
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error?.message ?? `Create failed (${res.status})`);
      } else {
        await loadPortals();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Create failed");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggleRevoke(row: DealPortalSslRow) {
    setError(null);
    const nextStatus = row.status === "REVOKED" ? "ACTIVE_SSL" : "REVOKED";
    const res = await fetch(
      "/api/v2/docusend_papermaker/deal-portal-cname-ssl",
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
    await loadPortals();
  }

  async function handleDelete(id: string) {
    setError(null);
    const res = await fetch(
      `/api/v2/docusend_papermaker/deal-portal-cname-ssl?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(id)}`,
      { method: "DELETE" },
    );
    const data = await res.json();
    if (!res.ok) {
      setError(data?.error?.message ?? `Delete failed (${res.status})`);
      return;
    }
    await loadPortals();
  }

  return (
    <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            R35-F65 Custom White-Label Deal Portal &amp; CNAME Edge SSL
          </h2>
          <p className="text-xs text-slate-500">
            Zero-touch CNAME verification · TLS 1.3 + HSTS · &lt;90s verify SLA
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadPortals()}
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
          Degraded mode active: edge certificate renewals queued.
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
          Custom Hostname
          <input
            type="text"
            value={hostname}
            onChange={(e) => setHostname(e.target.value)}
            required
            className="mt-1 block rounded border border-slate-300 px-2 py-1 text-sm"
          />
        </label>
        <label className="text-xs text-slate-700">
          Observed CNAME
          <input
            type="text"
            value={observedCname}
            onChange={(e) => setObservedCname(e.target.value)}
            className="mt-1 block rounded border border-slate-300 px-2 py-1 text-sm"
          />
        </label>
        <button
          type="submit"
          disabled={submitting}
          className="rounded bg-slate-900 px-4 py-1.5 text-sm font-medium text-white disabled:opacity-50"
        >
          {submitting ? "Provisioning..." : "Provision Portal SSL"}
        </button>
      </form>

      {loading ? (
        <p className="text-sm text-slate-500">Loading custom deal portals...</p>
      ) : items.length === 0 ? (
        <p className="text-sm text-slate-500">
          No custom white-label portals for team {teamId}.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 text-slate-500">
              <tr>
                <th className="py-2 pr-3">Hostname</th>
                <th className="py-2 pr-3">CNAME Target</th>
                <th className="py-2 pr-3">TLS / Latency</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((row) => (
                <tr key={row.id}>
                  <td className="py-2 pr-3 font-mono">{row.hostname}</td>
                  <td className="py-2 pr-3 font-mono">{row.cnameTarget}</td>
                  <td className="py-2 pr-3">
                    {row.tlsVersion} ({row.verifyLatencySec}s)
                  </td>
                  <td className="py-2 pr-3">
                    {row.status} (v{row.version})
                  </td>
                  <td className="space-x-2 py-2">
                    <button
                      type="button"
                      onClick={() => void handleToggleRevoke(row)}
                      className="rounded border border-slate-300 px-2 py-0.5 text-xs"
                    >
                      {row.status === "REVOKED" ? "Activate" : "Revoke"}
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
