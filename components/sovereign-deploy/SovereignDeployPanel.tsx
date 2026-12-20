"use client";

import React, { useCallback, useEffect, useState } from "react";
import type { DeploymentStatus } from "@/lib/sovereign-deploy/types";

interface DeploymentReleaseItem {
  id: string;
  teamId: string;
  idempotencyKey: string;
  releaseTag: string;
  chartVersion: string;
  airGapped: boolean;
  bootLatencySec: number;
  bundleSha256: string;
  status: DeploymentStatus;
  version: number;
  auditChecksum: string;
  createdAt: string;
  updatedAt: string;
}

const API_BASE = "/api/v2/docusend_papermaker/sovereign-deploy";

const STATUS_BADGE_CLASSES: Record<DeploymentStatus, string> = {
  RECONCILED: "bg-emerald-100 text-emerald-800 border-emerald-300",
  DEPLOYING: "bg-sky-100 text-sky-800 border-sky-300",
  ROLLED_BACK: "bg-amber-100 text-amber-800 border-amber-300",
  DEGRADED: "bg-rose-100 text-rose-800 border-rose-300",
};

export function SovereignDeployPanel({ teamId }: { teamId: string }) {
  const [items, setItems] = useState<DeploymentReleaseItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);

  const [releaseTag, setReleaseTag] = useState<string>("v1.0.0-airgap");
  const [chartVersion, setChartVersion] = useState<string>("1.0.0");
  const [airGapped, setAirGapped] = useState<boolean>(true);
  const [bootLatencySec, setBootLatencySec] = useState<number>(42);

  const loadReleases = useCallback(async () => {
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
      const json = await response.json();
      if (!response.ok) {
        throw new Error(
          json.message || `Failed to load releases (${response.status})`,
        );
      }
      setItems(Array.isArray(json.data) ? json.data : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load releases.");
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadReleases();
  }, [loadReleases]);

  const handleCreate = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    setSuccessMessage(null);

    try {
      const idempotencyKey = `ui-${Date.now()}-${releaseTag}`;
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId,
            idempotencyKey,
            releaseTag,
            chartVersion,
            airGapped,
            bootLatencySec: Number(bootLatencySec),
            status: "RECONCILED",
          }),
        },
      );
      const json = await response.json();
      if (!response.ok) {
        throw new Error(
          json.message || `Failed to create release (${response.status})`,
        );
      }
      const statusLabel = json.data?.status ?? "RECONCILED";
      setSuccessMessage(
        `Release ${json.data?.releaseTag ?? releaseTag} created with status ${statusLabel}.`,
      );
      await loadReleases();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to create release.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdateStatus = async (
    item: DeploymentReleaseItem,
    nextStatus: DeploymentStatus,
  ) => {
    setError(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "PATCH",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId,
            id: item.id,
            expectedVersion: item.version,
            status: nextStatus,
          }),
        },
      );
      const json = await response.json();
      if (!response.ok) {
        throw new Error(
          json.message || `Failed to update status (${response.status})`,
        );
      }
      setSuccessMessage(
        `Updated ${item.releaseTag} to ${json.data?.status ?? nextStatus} (v${json.data?.version ?? item.version + 1}).`,
      );
      await loadReleases();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update status.");
    }
  };

  const handleDelete = async (item: DeploymentReleaseItem) => {
    setError(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(item.id)}`,
        {
          method: "DELETE",
          credentials: "include",
        },
      );
      const json = await response.json();
      if (!response.ok) {
        throw new Error(
          json.message || `Failed to delete release (${response.status})`,
        );
      }
      setSuccessMessage(`Deleted release ${item.releaseTag}.`);
      await loadReleases();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to delete release.",
      );
    }
  };

  const hasDegraded = items.some((item) => item.status === "DEGRADED");

  return (
    <section
      className="space-y-4 rounded-lg border border-slate-200 bg-white p-6 shadow-sm"
      aria-label="Air-Gapped Sovereign Docker and Helm Bundle"
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Sovereign Air-Gapped Deployments (R35-F31)
          </h2>
          <p className="text-sm text-slate-600">
            Manage declarative Docker/Helm releases and verify the &lt;90s boot
            SLA.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadReleases()}
          disabled={loading}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Refresh
        </button>
      </header>

      {error && (
        <div
          role="alert"
          className="rounded-md border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
        >
          {error}
        </div>
      )}

      {successMessage && (
        <div
          role="status"
          className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
        >
          {successMessage}
        </div>
      )}

      {hasDegraded && (
        <div
          role="status"
          className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          Degraded release detected: one or more deployments exceeded the
          &lt;90s boot SLA or drifted from their SHA-256 bundle digest.
        </div>
      )}

      <form
        onSubmit={(e) => void handleCreate(e)}
        className="grid grid-cols-1 gap-3 rounded-md border border-slate-200 bg-slate-50 p-4 md:grid-cols-5"
      >
        <label className="flex flex-col text-xs font-medium text-slate-700">
          Release Tag
          <input
            type="text"
            required
            value={releaseTag}
            onChange={(e) => setReleaseTag(e.target.value)}
            className="mt-1 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
          />
        </label>

        <label className="flex flex-col text-xs font-medium text-slate-700">
          Helm Chart Version
          <input
            type="text"
            required
            value={chartVersion}
            onChange={(e) => setChartVersion(e.target.value)}
            className="mt-1 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
          />
        </label>

        <label className="flex flex-col text-xs font-medium text-slate-700">
          Boot Latency (sec)
          <input
            type="number"
            min={0}
            required
            value={bootLatencySec}
            onChange={(e) => setBootLatencySec(Number(e.target.value))}
            className="mt-1 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
          />
        </label>

        <label className="flex items-center gap-2 pt-5 text-xs font-medium text-slate-700">
          <input
            type="checkbox"
            checked={airGapped}
            onChange={(e) => setAirGapped(e.target.checked)}
            className="h-4 w-4 rounded border-slate-300"
          />
          Air-Gapped Bundle
        </label>

        <div className="flex items-end">
          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-md bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? "Reconciling..." : "Create Release"}
          </button>
        </div>
      </form>

      {loading ? (
        <div className="py-8 text-center text-sm text-slate-500">
          Loading sovereign deployment releases...
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-md border border-dashed border-slate-300 py-8 text-center text-sm text-slate-500">
          No deployment releases found for this team yet.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
            <thead className="bg-slate-50 text-xs font-semibold uppercase text-slate-600">
              <tr>
                <th className="px-3 py-2">Release</th>
                <th className="px-3 py-2">Chart</th>
                <th className="px-3 py-2">Boot SLA</th>
                <th className="px-3 py-2">Bundle SHA-256</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Version</th>
                <th className="px-3 py-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((item) => (
                <tr key={item.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2 font-medium text-slate-900">
                    {item.releaseTag}
                    {item.airGapped && (
                      <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                        AIR-GAPPED
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-slate-700">
                    {item.chartVersion}
                  </td>
                  <td className="px-3 py-2 text-slate-700">
                    {item.bootLatencySec}s
                  </td>
                  <td className="px-3 py-2 font-mono text-xs text-slate-600">
                    {item.bundleSha256.slice(0, 12)}...
                  </td>
                  <td className="px-3 py-2">
                    <span
                      className={`inline-block rounded-full border px-2 py-0.5 text-xs font-medium ${STATUS_BADGE_CLASSES[item.status]}`}
                    >
                      {item.status}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-slate-600">v{item.version}</td>
                  <td className="px-3 py-2">
                    <div className="flex flex-wrap gap-2">
                      <select
                        aria-label={`Update status for ${item.releaseTag}`}
                        value={item.status}
                        onChange={(e) =>
                          void handleUpdateStatus(
                            item,
                            e.target.value as DeploymentStatus,
                          )
                        }
                        className="rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800"
                      >
                        <option value="RECONCILED">RECONCILED</option>
                        <option value="DEPLOYING">DEPLOYING</option>
                        <option value="ROLLED_BACK">ROLLED_BACK</option>
                        <option value="DEGRADED">DEGRADED</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => void handleDelete(item)}
                        className="rounded border border-rose-200 px-2 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50"
                      >
                        Delete
                      </button>
                    </div>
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
