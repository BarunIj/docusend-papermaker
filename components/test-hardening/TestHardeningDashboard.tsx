"use client";

import React, { useEffect, useState } from "react";

interface HardeningRunSummary {
  id: string;
  suiteName: string;
  status: string;
  passedCount: number;
  failedCount: number;
  skippedCount: number;
  version: number;
  auditChecksum: string;
}

export interface TestHardeningDashboardProps {
  teamId: string;
}

export function TestHardeningDashboard({
  teamId,
}: TestHardeningDashboardProps) {
  const [runs, setRuns] = useState<HardeningRunSummary[]>([]);
  const [degraded, setDegraded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(
          `/api/v2/docusend_papermaker/zero-to-1500-automated-test-hardening?teamId=${encodeURIComponent(teamId)}`,
        );
        if (!res.ok) {
          const payload = (await res.json().catch(() => ({}))) as {
            error?: { message?: string };
          };
          throw new Error(
            payload.error?.message ?? `Request failed with ${res.status}`,
          );
        }
        const data = (await res.json()) as {
          runs: HardeningRunSummary[];
          degraded: boolean;
        };
        if (active) {
          setRuns(data.runs ?? []);
          setDegraded(Boolean(data.degraded));
        }
      } catch (err) {
        if (active) {
          setError(
            err instanceof Error
              ? err.message
              : "Failed to load hardening runs.",
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [teamId]);

  return (
    <section
      aria-label="Automated Test Hardening Runs"
      className="rounded-lg border p-4 space-y-4"
    >
      <header className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">
          Automated Test Hardening Pipeline
        </h2>
        <span
          role="status"
          className="text-xs font-medium px-2 py-1 rounded border"
        >
          {degraded ? "Degraded Fallback Active" : "Healthy"}
        </span>
      </header>

      {degraded && (
        <div role="alert" className="rounded border p-3 text-sm">
          Upstream Papermark worker pool degraded for this team. Deterministic
          local fallback execution order is active.
        </div>
      )}

      {loading && (
        <p role="status" aria-busy="true" className="text-sm">
          Loading test hardening runs...
        </p>
      )}

      {!loading && error && (
        <div role="alert" className="rounded border p-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {!loading && !error && runs.length === 0 && (
        <p className="text-sm">
          No test hardening runs recorded for this team yet.
        </p>
      )}

      {!loading && !error && runs.length > 0 && (
        <ul className="divide-y">
          {runs.map((run) => (
            <li
              key={run.id}
              className="py-2 flex items-center justify-between text-sm"
            >
              <div>
                <p className="font-medium">{run.suiteName}</p>
                <p className="text-xs opacity-75">
                  v{run.version} · {run.status} · checksum{" "}
                  {run.auditChecksum.slice(0, 12)}
                </p>
              </div>
              <div className="text-xs font-mono">
                {run.passedCount} pass / {run.failedCount} fail /{" "}
                {run.skippedCount} skip
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
