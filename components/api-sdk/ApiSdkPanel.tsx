"use client";

import React, { useCallback, useEffect, useState } from "react";

interface ApiGrantRow {
  id: string;
  keyPrefix: string;
  sdkLanguage: string;
  contractVersion: string;
  status: string;
  version: number;
  createdAt: string;
}

export function ApiSdkPanel({ teamId }: { teamId: string }) {
  const [items, setItems] = useState<ApiGrantRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [degraded, setDegraded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sdkLanguage, setSdkLanguage] = useState("typescript");
  const [scopesText, setScopesText] = useState("documents:read,links:write");
  const [createdKey, setCreatedKey] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const loadGrants = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/v2/docusend_papermaker/api-sdk?teamId=${encodeURIComponent(teamId)}`,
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
    void loadGrants();
  }, [loadGrants]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setCreatedKey(null);
    try {
      const scopes = scopesText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await fetch("/api/v2/docusend_papermaker/api-sdk", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          idempotencyKey: `sdk-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          sdkLanguage,
          contractVersion: "v1.0.0",
          scopes,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error?.message ?? `Create failed (${res.status})`);
      } else {
        if (typeof data.plainKey === "string") {
          setCreatedKey(data.plainKey);
        }
        await loadGrants();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Create failed");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRevoke(row: ApiGrantRow) {
    setError(null);
    const res = await fetch("/api/v2/docusend_papermaker/api-sdk", {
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
    await loadGrants();
  }

  async function handleDelete(id: string) {
    setError(null);
    const res = await fetch(
      `/api/v2/docusend_papermaker/api-sdk?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(id)}`,
      { method: "DELETE" },
    );
    const data = await res.json();
    if (!res.ok) {
      setError(data?.error?.message ?? `Delete failed (${res.status})`);
      return;
    }
    await loadGrants();
  }

  return (
    <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            R35-F16 Frozen v1.0 OpenAPI/gRPC &amp; Typed Client SDKs
          </h2>
          <p className="text-xs text-slate-500">
            Contract v1.0.0 · gRPC signet.docusend.v1 · SHA-256 hashed grants
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadGrants()}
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

      {createdKey && (
        <div
          role="status"
          className="rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-900"
        >
          New API key (shown once): <code>{createdKey}</code>
        </div>
      )}

      <form
        onSubmit={(e) => void handleCreate(e)}
        className="flex flex-wrap items-end gap-3"
      >
        <label className="text-xs text-slate-700">
          SDK Language
          <select
            value={sdkLanguage}
            onChange={(e) => setSdkLanguage(e.target.value)}
            className="mt-1 block rounded border border-slate-300 px-2 py-1 text-sm"
          >
            <option value="typescript">TypeScript</option>
            <option value="python">Python</option>
            <option value="go">Go</option>
            <option value="java">Java</option>
            <option value="rust">Rust</option>
          </select>
        </label>
        <label className="flex-1 text-xs text-slate-700">
          Scopes (comma-separated)
          <input
            type="text"
            value={scopesText}
            onChange={(e) => setScopesText(e.target.value)}
            className="mt-1 block w-full rounded border border-slate-300 px-2 py-1 text-sm"
          />
        </label>
        <button
          type="submit"
          disabled={submitting}
          className="rounded bg-slate-900 px-4 py-1.5 text-sm font-medium text-white disabled:opacity-50"
        >
          {submitting ? "Issuing..." : "Issue SDK Grant"}
        </button>
      </form>

      {loading ? (
        <p className="text-sm text-slate-500">Loading API key grants...</p>
      ) : items.length === 0 ? (
        <p className="text-sm text-slate-500">
          No API key grants issued for team {teamId}.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 text-slate-500">
              <tr>
                <th className="py-2 pr-3">Prefix</th>
                <th className="py-2 pr-3">SDK</th>
                <th className="py-2 pr-3">Contract</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 pr-3">Version</th>
                <th className="py-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((row) => (
                <tr key={row.id}>
                  <td className="py-2 pr-3 font-mono">{row.keyPrefix}</td>
                  <td className="py-2 pr-3">{row.sdkLanguage}</td>
                  <td className="py-2 pr-3">{row.contractVersion}</td>
                  <td className="py-2 pr-3">{row.status}</td>
                  <td className="py-2 pr-3">v{row.version}</td>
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
