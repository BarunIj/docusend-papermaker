"use client";

import React, { useCallback, useEffect, useState } from "react";

export interface CiQualityPanelProps {
  teamId: string;
}

interface SnapshotView {
  id: string;
  teamId: string;
  idempotencyKey: string;
  suiteName: string;
  passCount: number;
  failCount: number;
  idorFuzzScore: number;
  p95LatencyMs: number;
  status: "PASSED" | "FAILED";
  version: number;
  auditChecksum: string;
  checksumValid?: boolean;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
  payloadJson?: {
    branch?: string;
    commitSha?: string;
    environment?: string;
    gateReasons?: string[];
  };
}

interface SummaryView {
  total: number;
  passed: number;
  failed: number;
  averageIdorFuzzScore: number;
  maxP95LatencyMs: number;
  checksumMismatchCount: number;
}

const API_ENDPOINT = "/api/v2/docusend_papermaker/ci-quality";

export function CiQualityPanel({ teamId }: CiQualityPanelProps) {
  const [snapshots, setSnapshots] = useState<SnapshotView[]>([]);
  const [summary, setSummary] = useState<SummaryView | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const [suiteName, setSuiteName] = useState<string>(
    "r35-contract-load-regression",
  );
  const [passCount, setPassCount] = useState<number>(48);
  const [failCount, setFailCount] = useState<number>(0);
  const [p95LatencyMs, setP95LatencyMs] = useState<number>(142);
  const [idorBlockedCount, setIdorBlockedCount] = useState<number>(10);
  const [idorTotalCount, setIdorTotalCount] = useState<number>(10);

  const loadSnapshots = useCallback(async () => {
    if (!teamId) return;
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(
        `${API_ENDPOINT}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          headers: { Accept: "application/json" },
          cache: "no-store",
        },
      );
      const data = await response.json();
      if (!response.ok) {
        setError(
          data?.error?.message ?? "Failed to load CI quality snapshots.",
        );
        return;
      }
      setSnapshots(Array.isArray(data.snapshots) ? data.snapshots : []);
      setSummary(data.summary ?? null);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Network error loading snapshots.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadSnapshots();
  }, [loadSnapshots]);

  const handleRecordSnapshot = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);

    try {
      const totalVectors = Math.max(1, idorTotalCount);
      const blockedVectors = Math.max(
        0,
        Math.min(totalVectors, idorBlockedCount),
      );
      const idorMatrix = Array.from({ length: totalVectors }, (_, idx) => ({
        endpoint: `/api/v2/docusend_papermaker/resource/${idx + 1}`,
        vector: `cross-tenant-idor-${idx + 1}`,
        blocked: idx < blockedVectors,
        httpStatus: idx < blockedVectors ? 403 : 200,
      }));

      const idempotencyKey = `ui-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

      const response = await fetch(API_ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          teamId,
          idempotencyKey,
          suiteName: suiteName.trim(),
          passCount: Number(passCount),
          failCount: Number(failCount),
          p95LatencyMs: Number(p95LatencyMs),
          idorMatrix,
          contractChecks: [
            { name: "openapi-v2-schema", passed: true },
            { name: "fail-closed-auth-guard", passed: true },
          ],
        }),
      });

      const data = await response.json();
      if (!response.ok) {
        setError(data?.error?.message ?? "Failed to record CI snapshot.");
        return;
      }
      await loadSnapshots();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Network error recording snapshot.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteSnapshot = async (snapshot: SnapshotView) => {
    setError(null);
    try {
      const response = await fetch(API_ENDPOINT, {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          teamId,
          id: snapshot.id,
          expectedVersion: snapshot.version,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        setError(data?.error?.message ?? "Failed to delete snapshot.");
        return;
      }
      await loadSnapshots();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Network error deleting snapshot.",
      );
    }
  };

  return (
    <section className="space-y-6 rounded-lg border border-gray-200 bg-white p-6 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">
            Automated Contract, Load &amp; Regression CI Suite
          </h2>
          <p className="text-sm text-gray-500">
            Fail-closed quality gates, IDOR fuzz scoring, and signed snapshot
            audit trails.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadSnapshots()}
          disabled={loading}
          className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
        >
          {loading ? "Refreshing..." : "Refresh"}
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
        >
          {error}
        </div>
      )}

      {summary && (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <div className="rounded-md border border-gray-100 bg-gray-50 p-3">
            <div className="text-xs font-medium uppercase text-gray-500">
              Snapshots
            </div>
            <div className="mt-1 text-xl font-semibold text-gray-900">
              {summary.total}
            </div>
          </div>
          <div className="rounded-md border border-gray-100 bg-gray-50 p-3">
            <div className="text-xs font-medium uppercase text-gray-500">
              Gate Pass / Fail
            </div>
            <div className="mt-1 text-xl font-semibold text-gray-900">
              {summary.passed} / {summary.failed}
            </div>
          </div>
          <div className="rounded-md border border-gray-100 bg-gray-50 p-3">
            <div className="text-xs font-medium uppercase text-gray-500">
              Avg IDOR Fuzz
            </div>
            <div className="mt-1 text-xl font-semibold text-gray-900">
              {summary.averageIdorFuzzScore}%
            </div>
          </div>
          <div className="rounded-md border border-gray-100 bg-gray-50 p-3">
            <div className="text-xs font-medium uppercase text-gray-500">
              Peak P95 Latency
            </div>
            <div className="mt-1 text-xl font-semibold text-gray-900">
              {summary.maxP95LatencyMs} ms
            </div>
          </div>
        </div>
      )}

      <form
        onSubmit={(e) => void handleRecordSnapshot(e)}
        className="grid grid-cols-1 gap-4 rounded-md border border-gray-200 bg-gray-50 p-4 sm:grid-cols-3"
      >
        <label className="flex flex-col text-xs font-medium text-gray-700">
          Suite Name
          <input
            type="text"
            value={suiteName}
            onChange={(e) => setSuiteName(e.target.value)}
            required
            className="mt-1 rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-sm text-gray-900"
          />
        </label>
        <label className="flex flex-col text-xs font-medium text-gray-700">
          Pass Count
          <input
            type="number"
            min={0}
            value={passCount}
            onChange={(e) => setPassCount(Number(e.target.value))}
            required
            className="mt-1 rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-sm text-gray-900"
          />
        </label>
        <label className="flex flex-col text-xs font-medium text-gray-700">
          Fail Count
          <input
            type="number"
            min={0}
            value={failCount}
            onChange={(e) => setFailCount(Number(e.target.value))}
            required
            className="mt-1 rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-sm text-gray-900"
          />
        </label>
        <label className="flex flex-col text-xs font-medium text-gray-700">
          P95 Latency (ms)
          <input
            type="number"
            min={0}
            value={p95LatencyMs}
            onChange={(e) => setP95LatencyMs(Number(e.target.value))}
            required
            className="mt-1 rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-sm text-gray-900"
          />
        </label>
        <label className="flex flex-col text-xs font-medium text-gray-700">
          IDOR Blocked / Total
          <div className="mt-1 flex items-center gap-2">
            <input
              type="number"
              min={0}
              value={idorBlockedCount}
              onChange={(e) => setIdorBlockedCount(Number(e.target.value))}
              className="w-1/2 rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-900"
            />
            <span className="text-gray-500">/</span>
            <input
              type="number"
              min={1}
              value={idorTotalCount}
              onChange={(e) => setIdorTotalCount(Number(e.target.value))}
              className="w-1/2 rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-900"
            />
          </div>
        </label>
        <div className="flex items-end">
          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-md bg-gray-900 px-3 py-2 text-sm font-medium text-white hover:bg-gray-800 disabled:opacity-50"
          >
            {submitting ? "Recording..." : "Record CI Snapshot"}
          </button>
        </div>
      </form>

      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-gray-200 text-left text-sm">
          <thead className="bg-gray-50 text-xs uppercase text-gray-500">
            <tr>
              <th className="px-3 py-2">Suite</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Pass / Fail</th>
              <th className="px-3 py-2">IDOR Fuzz</th>
              <th className="px-3 py-2">P95</th>
              <th className="px-3 py-2">Integrity</th>
              <th className="px-3 py-2">Version</th>
              <th className="px-3 py-2 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {snapshots.length === 0 && !loading ? (
              <tr>
                <td
                  colSpan={8}
                  className="px-3 py-6 text-center text-sm text-gray-500"
                >
                  No CI quality snapshots recorded for this team yet.
                </td>
              </tr>
            ) : (
              snapshots.map((snap) => (
                <tr key={snap.id}>
                  <td className="px-3 py-2 font-medium text-gray-900">
                    {snap.suiteName}
                  </td>
                  <td className="px-3 py-2">
                    <span
                      className={
                        snap.status === "PASSED"
                          ? "inline-flex rounded-full bg-green-100 px-2 py-0.5 text-xs font-semibold text-green-800"
                          : "inline-flex rounded-full bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-800"
                      }
                    >
                      {snap.status}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-gray-700">
                    {snap.passCount} / {snap.failCount}
                  </td>
                  <td className="px-3 py-2 text-gray-700">
                    {snap.idorFuzzScore}%
                  </td>
                  <td className="px-3 py-2 text-gray-700">
                    {snap.p95LatencyMs} ms
                  </td>
                  <td className="px-3 py-2 text-xs text-gray-600">
                    {snap.checksumValid === false ? "Tampered" : "Verified"}
                  </td>
                  <td className="px-3 py-2 text-gray-700">v{snap.version}</td>
                  <td className="px-3 py-2 text-right">
                    <button
                      type="button"
                      onClick={() => void handleDeleteSnapshot(snap)}
                      className="text-xs font-medium text-red-600 hover:text-red-800"
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export default CiQualityPanel;
