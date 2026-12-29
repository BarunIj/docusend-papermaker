"use client";

import React, { useCallback, useEffect, useState } from "react";

interface RemoteUnshareRow {
  id: string;
  linkId: string;
  revokeLatencyMs: number;
  status: string;
  version: number;
}

export function RemoteUnshareFencePanel({ teamId }: { teamId: string }) {
  const [items, setItems] = useState<RemoteUnshareRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [degraded, setDegraded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [linkId, setLinkId] = useState("link_series_b_room");
  const [blockedAsn, setBlockedAsn] = useState("AS9009");
  const [submitting, setSubmitting] = useState(false);

  const loadFences = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/v2/docusend_papermaker/remote-unshare-fence?teamId=${encodeURIComponent(teamId)}`,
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
    void loadFences();
  }, [loadFences]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(
        "/api/v2/docusend_papermaker/remote-unshare-fence",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId,
            idempotencyKey: `fence-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            linkId,
            blockedAsns: [blockedAsn],
            allowlistCidrs: ["198.51.100.0/24"],
            revokeImmediately: false,
            revokeLatencyMs: 18,
          }),
        },
      );
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error?.message ?? `Create failed (${res.status})`);
      } else {
        await loadFences();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Create failed");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleKillSwitch(row: RemoteUnshareRow) {
    setError(null);
    const nextStatus = row.status === "REVOKED" ? "ACTIVE" : "REVOKED";
    const res = await fetch(
      "/api/v2/docusend_papermaker/remote-unshare-fence",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          id: row.id,
          expectedVersion: row.version,
          status: nextStatus,
          reason:
            nextStatus === "REVOKED"
              ? "Operator triggered Remote UNshare kill-switch"
              : "Operator restored link",
        }),
      },
    );
    const data = await res.json();
    if (!res.ok) {
      setError(data?.error?.message ?? `Update failed (${res.status})`);
      return;
    }
    await loadFences();
  }

  async function handleDelete(id: string) {
    setError(null);
    const res = await fetch(
      `/api/v2/docusend_papermaker/remote-unshare-fence?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(id)}`,
      { method: "DELETE" },
    );
    const data = await res.json();
    if (!res.ok) {
      setError(data?.error?.message ?? `Delete failed (${res.status})`);
      return;
    }
    await loadFences();
  }

  return (
    <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            R35-F55 Remote UNshare™ Kill-Switch &amp; IP/ASN Fence
          </h2>
          <p className="text-xs text-slate-500">
            &lt;50ms global revoke SLA · ASN fencing · Corporate VPN allowlist
            override
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadFences()}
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
          Degraded mode active: edge fence propagation queued.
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
          Link ID
          <input
            type="text"
            value={linkId}
            onChange={(e) => setLinkId(e.target.value)}
            required
            className="mt-1 block rounded border border-slate-300 px-2 py-1 text-sm"
          />
        </label>
        <label className="text-xs text-slate-700">
          Blocked ASN
          <input
            type="text"
            value={blockedAsn}
            onChange={(e) => setBlockedAsn(e.target.value)}
            required
            className="mt-1 block w-28 rounded border border-slate-300 px-2 py-1 text-sm"
          />
        </label>
        <button
          type="submit"
          disabled={submitting}
          className="rounded bg-slate-900 px-4 py-1.5 text-sm font-medium text-white disabled:opacity-50"
        >
          {submitting ? "Enforcing..." : "Add Fence Policy"}
        </button>
      </form>

      {loading ? (
        <p className="text-sm text-slate-500">Loading fence policies...</p>
      ) : items.length === 0 ? (
        <p className="text-sm text-slate-500">
          No remote UNshare fences for team {teamId}.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 text-slate-500">
              <tr>
                <th className="py-2 pr-3">Link</th>
                <th className="py-2 pr-3">Revoke Latency</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((row) => (
                <tr key={row.id}>
                  <td className="py-2 pr-3 font-mono">{row.linkId}</td>
                  <td className="py-2 pr-3">{row.revokeLatencyMs}ms</td>
                  <td className="py-2 pr-3">
                    {row.status} (v{row.version})
                  </td>
                  <td className="space-x-2 py-2">
                    <button
                      type="button"
                      onClick={() => void handleKillSwitch(row)}
                      className="rounded border border-slate-300 px-2 py-0.5 text-xs"
                    >
                      {row.status === "REVOKED" ? "Restore" : "UNshare Kill"}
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
