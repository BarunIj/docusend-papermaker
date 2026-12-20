"use client";

import React, { useCallback, useEffect, useState } from "react";

type PolicyStatus = "ENFORCED" | "OPTIONAL" | "DISABLED" | "DEGRADED";

interface PolicyItem {
  id: string;
  teamId: string;
  idempotencyKey: string;
  folderId: string;
  requireFido2: boolean;
  ssoDomain: string;
  verifyLatencyMs: number;
  status: PolicyStatus;
  version: number;
  auditChecksum: string;
  updatedAt: string;
}

const API_BASE = "/api/v2/docusend_papermaker/webauthn-stepup-policy";

const STATUS_BADGE_CLASSES: Record<PolicyStatus, string> = {
  ENFORCED: "bg-emerald-100 text-emerald-800",
  OPTIONAL: "bg-blue-100 text-blue-800",
  DISABLED: "bg-gray-100 text-gray-700",
  DEGRADED: "bg-amber-100 text-amber-800",
};

export function WebauthnStepupPolicyPanel({ teamId }: { teamId: string }) {
  const [policies, setPolicies] = useState<PolicyItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [folderId, setFolderId] = useState("");
  const [ssoDomain, setSsoDomain] = useState("");
  const [requireFido2, setRequireFido2] = useState(true);
  const [verifyLatencyMs, setVerifyLatencyMs] = useState(450);

  const loadPolicies = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          credentials: "include",
          cache: "no-store",
        },
      );
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(
          body?.error?.message ??
            `Failed to load policies (${response.status})`,
        );
      }
      setPolicies(Array.isArray(body?.items) ? body.items : []);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to load step-up policies.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    if (teamId) {
      void loadPolicies();
    }
  }, [teamId, loadPolicies]);

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const idempotencyKey =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `f57-${Date.now()}`;
      const response = await fetch(API_BASE, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          idempotencyKey,
          folderId: folderId.trim(),
          ssoDomain: ssoDomain.trim().toLowerCase(),
          requireFido2,
          verifyLatencyMs: Number(verifyLatencyMs),
          status: "ENFORCED",
        }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(
          body?.error?.message ?? `Create failed (${response.status})`,
        );
      }
      setFolderId("");
      setSsoDomain("");
      setRequireFido2(true);
      setVerifyLatencyMs(450);
      setNotice("Step-up policy created.");
      await loadPolicies();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create policy.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdateStatus = async (
    item: PolicyItem,
    nextStatus: PolicyStatus,
  ) => {
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(API_BASE, {
        method: "PATCH",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: item.id,
          teamId,
          expectedVersion: item.version,
          status: nextStatus,
        }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(
          body?.error?.message ?? `Update failed (${response.status})`,
        );
      }
      setNotice(`Policy updated to ${body?.data?.status ?? nextStatus}.`);
      await loadPolicies();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to update policy status.",
      );
    }
  };

  const handleDelete = async (item: PolicyItem) => {
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(
        `${API_BASE}?id=${encodeURIComponent(item.id)}&teamId=${encodeURIComponent(teamId)}`,
        {
          method: "DELETE",
          credentials: "include",
        },
      );
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(
          body?.error?.message ?? `Delete failed (${response.status})`,
        );
      }
      setNotice("Policy deleted.");
      await loadPolicies();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete policy.");
    }
  };

  const hasDegraded = policies.some(
    (item) => item.status === "DEGRADED" || item.verifyLatencyMs >= 2000,
  );

  return (
    <section
      aria-label="Hardware-Key WebAuthn & Domain-SSO Step-Up Policies"
      className="space-y-4 rounded-lg border border-gray-200 bg-white p-4"
    >
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">
            Hardware-Key (WebAuthn) &amp; Domain-SSO Step-Up
          </h2>
          <p className="text-sm text-gray-600">
            Per-folder FIDO2 passkey and OIDC domain-SSO enforcement (SLA &lt;
            2000ms).
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadPolicies()}
          disabled={loading}
          className="rounded border border-gray-300 px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
        >
          Refresh
        </button>
      </div>

      {hasDegraded && (
        <div
          role="status"
          className="rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
        >
          Degraded state detected: one or more policies have verify latency at
          or above the 2000ms SLA threshold.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800"
        >
          {error}
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="rounded border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-800"
        >
          {notice}
        </div>
      )}

      <form
        onSubmit={handleCreate}
        className="grid grid-cols-1 gap-3 rounded border border-gray-100 bg-gray-50 p-3 sm:grid-cols-4"
      >
        <input
          type="text"
          required
          value={folderId}
          onChange={(e) => setFolderId(e.target.value)}
          placeholder="Folder ID (e.g. fld_finance)"
          className="rounded border border-gray-300 px-2.5 py-1.5 text-sm"
        />
        <input
          type="text"
          required
          value={ssoDomain}
          onChange={(e) => setSsoDomain(e.target.value)}
          placeholder="SSO Domain (e.g. acme.com)"
          className="rounded border border-gray-300 px-2.5 py-1.5 text-sm"
        />
        <input
          type="number"
          min={1}
          max={60000}
          value={verifyLatencyMs}
          onChange={(e) => setVerifyLatencyMs(Number(e.target.value))}
          placeholder="Latency ms"
          className="rounded border border-gray-300 px-2.5 py-1.5 text-sm"
        />
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-1.5 text-sm text-gray-700">
            <input
              type="checkbox"
              checked={requireFido2}
              onChange={(e) => setRequireFido2(e.target.checked)}
            />
            FIDO2
          </label>
          <button
            type="submit"
            disabled={submitting}
            className="ml-auto rounded bg-gray-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-gray-800 disabled:opacity-50"
          >
            {submitting ? "Saving..." : "Add Policy"}
          </button>
        </div>
      </form>

      {loading ? (
        <div className="py-6 text-center text-sm text-gray-500">
          Loading step-up policies...
        </div>
      ) : policies.length === 0 ? (
        <div className="py-6 text-center text-sm text-gray-500">
          No WebAuthn/SSO step-up policies configured for this team.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-gray-200 text-xs uppercase text-gray-500">
                <th className="py-2 pr-3">Folder</th>
                <th className="py-2 pr-3">SSO Domain</th>
                <th className="py-2 pr-3">FIDO2</th>
                <th className="py-2 pr-3">Latency</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 pr-3">Ver</th>
                <th className="py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {policies.map((item) => (
                <tr key={item.id} className="border-b border-gray-100">
                  <td className="py-2 pr-3 font-medium text-gray-900">
                    {item.folderId}
                  </td>
                  <td className="py-2 pr-3 text-gray-700">{item.ssoDomain}</td>
                  <td className="py-2 pr-3 text-gray-700">
                    {item.requireFido2 ? "Required" : "Optional"}
                  </td>
                  <td className="py-2 pr-3 text-gray-700">
                    {item.verifyLatencyMs}ms
                  </td>
                  <td className="py-2 pr-3">
                    <span
                      className={`inline-block rounded px-2 py-0.5 text-xs font-medium ${STATUS_BADGE_CLASSES[item.status]}`}
                    >
                      {item.status}
                    </span>
                  </td>
                  <td className="py-2 pr-3 text-gray-500">v{item.version}</td>
                  <td className="space-x-2 py-2 text-right">
                    <select
                      aria-label={`Status for ${item.folderId}`}
                      value={item.status}
                      onChange={(e) =>
                        void handleUpdateStatus(
                          item,
                          e.target.value as PolicyStatus,
                        )
                      }
                      className="rounded border border-gray-300 px-2 py-1 text-xs"
                    >
                      <option value="ENFORCED">ENFORCED</option>
                      <option value="OPTIONAL">OPTIONAL</option>
                      <option value="DISABLED">DISABLED</option>
                      <option value="DEGRADED">DEGRADED</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => void handleDelete(item)}
                      className="rounded border border-red-200 px-2 py-1 text-xs text-red-700 hover:bg-red-50"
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
