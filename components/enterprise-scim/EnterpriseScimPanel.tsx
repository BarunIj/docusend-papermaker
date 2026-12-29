"use client";

import React, { useCallback, useEffect, useState } from "react";

interface ScimSyncRow {
  id: string;
  idpProtocol: string;
  externalGroupId: string;
  mappedRole: string;
  tupleCount: number;
  propagationMs: number;
  status: string;
  version: number;
}

export function EnterpriseScimPanel({ teamId }: { teamId: string }) {
  const [items, setItems] = useState<ScimSyncRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [degraded, setDegraded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [idpProtocol, setIdpProtocol] = useState("OIDC");
  const [externalGroupId, setExternalGroupId] = useState("okta_eng_admins");
  const [mappedRole, setMappedRole] = useState("ADMIN");
  const [principalsText, setPrincipalsText] = useState(
    "alice@corp.io,bob@corp.io",
  );
  const [submitting, setSubmitting] = useState(false);

  const loadSyncs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/v2/docusend_papermaker/enterprise-scim?teamId=${encodeURIComponent(teamId)}`,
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
    void loadSyncs();
  }, [loadSyncs]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const memberPrincipals = principalsText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await fetch("/api/v2/docusend_papermaker/enterprise-scim", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          idempotencyKey: `scim-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          idpProtocol,
          externalGroupId,
          mappedRole,
          memberPrincipals,
          propagationMs: 18,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error?.message ?? `Sync failed (${res.status})`);
      } else {
        await loadSyncs();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sync failed");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRevoke(row: ScimSyncRow) {
    setError(null);
    const res = await fetch("/api/v2/docusend_papermaker/enterprise-scim", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        teamId,
        id: row.id,
        expectedVersion: row.version,
        status: "REVOKED",
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data?.error?.message ?? `Update failed (${res.status})`);
      return;
    }
    await loadSyncs();
  }

  async function handleDelete(id: string) {
    setError(null);
    const res = await fetch(
      `/api/v2/docusend_papermaker/enterprise-scim?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(id)}`,
      { method: "DELETE" },
    );
    const data = await res.json();
    if (!res.ok) {
      setError(data?.error?.message ?? `Delete failed (${res.status})`);
      return;
    }
    await loadSyncs();
  }

  return (
    <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            R35-F27 SSO (SAML/OIDC), SCIM &amp; Immutable Audit Log
          </h2>
          <p className="text-xs text-slate-500">
            Atomic SCIM-to-ReBAC tuple mapper · Chained SHA-256 audit ledger ·
            SLA &lt; 50ms propagation
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadSyncs()}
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
        <label className="text-xs text-slate-700">
          Protocol
          <select
            value={idpProtocol}
            onChange={(e) => setIdpProtocol(e.target.value)}
            className="mt-1 block rounded border border-slate-300 px-2 py-1 text-sm"
          >
            <option value="OIDC">OIDC</option>
            <option value="SAML_2_0">SAML 2.0</option>
            <option value="SCIM_2_0">SCIM 2.0</option>
          </select>
        </label>
        <label className="text-xs text-slate-700">
          External Group
          <input
            type="text"
            value={externalGroupId}
            onChange={(e) => setExternalGroupId(e.target.value)}
            className="mt-1 block rounded border border-slate-300 px-2 py-1 text-sm"
          />
        </label>
        <label className="text-xs text-slate-700">
          Role
          <select
            value={mappedRole}
            onChange={(e) => setMappedRole(e.target.value)}
            className="mt-1 block rounded border border-slate-300 px-2 py-1 text-sm"
          >
            <option value="ADMIN">ADMIN</option>
            <option value="MANAGER">MANAGER</option>
            <option value="MEMBER">MEMBER</option>
          </select>
        </label>
        <label className="flex-1 text-xs text-slate-700">
          Principals (comma-separated)
          <input
            type="text"
            value={principalsText}
            onChange={(e) => setPrincipalsText(e.target.value)}
            className="mt-1 block w-full rounded border border-slate-300 px-2 py-1 text-sm"
          />
        </label>
        <button
          type="submit"
          disabled={submitting}
          className="rounded bg-slate-900 px-4 py-1.5 text-sm font-medium text-white disabled:opacity-50"
        >
          {submitting ? "Syncing..." : "Sync Group"}
        </button>
      </form>

      {loading ? (
        <p className="text-sm text-slate-500">Loading SCIM sync ledger...</p>
      ) : items.length === 0 ? (
        <p className="text-sm text-slate-500">
          No SCIM sync entries recorded for team {teamId}.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 text-slate-500">
              <tr>
                <th className="py-2 pr-3">Protocol</th>
                <th className="py-2 pr-3">Group</th>
                <th className="py-2 pr-3">Role</th>
                <th className="py-2 pr-3">Tuples</th>
                <th className="py-2 pr-3">Latency</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((row) => (
                <tr key={row.id}>
                  <td className="py-2 pr-3">{row.idpProtocol}</td>
                  <td className="py-2 pr-3 font-mono">{row.externalGroupId}</td>
                  <td className="py-2 pr-3">{row.mappedRole}</td>
                  <td className="py-2 pr-3">{row.tupleCount}</td>
                  <td className="py-2 pr-3">{row.propagationMs}ms</td>
                  <td className="py-2 pr-3">
                    {row.status} (v{row.version})
                  </td>
                  <td className="space-x-2 py-2">
                    <button
                      type="button"
                      onClick={() => void handleRevoke(row)}
                      disabled={row.status === "REVOKED"}
                      className="rounded border border-slate-300 px-2 py-0.5 text-xs disabled:opacity-40"
                    >
                      Revoke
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
