"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";

interface LpBatchRunSummary {
  id: string;
  teamId: string;
  fundName: string;
  quarterLabel: string;
  status: "DRY_RUN" | "VERIFIED" | "COMMITTED" | "FAILED";
  manifestChecksumHex: string;
  lpCount: number;
  dryRunVerified: boolean;
  version: number;
  committedAt: string | null;
  createdAt: string;
}

interface TenantHealth {
  degraded: boolean;
  circuitState: "CLOSED" | "OPEN";
  recentFailures: number;
}

interface ApiListPayload {
  runs: LpBatchRunSummary[];
  health?: TenantHealth;
  error?: string;
}

const API_BASE = "/api/v2/docusend_papermaker/lp-batch-rooms";

const SAMPLE_CSV = [
  "lpId,lpName,lpEmail,attachmentFileName,attachmentSha256,k1FormRef",
  "lp-001,Sequoia Capital Endowment,ops-alpha@example.com,k1-lp-001-q4.pdf,aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa,K1-2026-001",
  "lp-002,Horizon Pension Trust,ops-beta@example.com,k1-lp-002-q4.pdf,bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb,K1-2026-002",
].join("\n");

export function LpBatchRoomsPanel({ teamId }: { teamId: string }) {
  const [runs, setRuns] = useState<LpBatchRunSummary[]>([]);
  const [health, setHealth] = useState<TenantHealth | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const [fundName, setFundName] = useState("Apex Growth Fund IV");
  const [quarterLabel, setQuarterLabel] = useState("2026-Q4");
  const [csvPayload, setCsvPayload] = useState(SAMPLE_CSV);

  const loadRuns = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}`,
        { cache: "no-store" },
      );
      const data = (await response.json()) as ApiListPayload;
      if (!response.ok) {
        setError(
          data.error ?? `Failed to load batch room runs (${response.status}).`,
        );
        if (response.status === 503) {
          setHealth({
            degraded: true,
            circuitState: "OPEN",
            recentFailures: 5,
          });
        }
        return;
      }
      setRuns(Array.isArray(data.runs) ? data.runs : []);
      setHealth(data.health ?? null);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Network error while loading batch runs.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadRuns();
  }, [loadRuns]);

  async function handleCreateDryRun(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(API_BASE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          teamId,
          fundName,
          quarterLabel,
          csvPayload,
        }),
      });
      const data = (await response.json()) as {
        run?: LpBatchRunSummary;
        error?: string;
      };
      if (!response.ok) {
        setError(data.error ?? `Dry-run creation failed (${response.status}).`);
        return;
      }
      setSuccessMessage(
        `Created dry-run ${data.run?.id ?? ""} with checksum ${data.run?.manifestChecksumHex.slice(0, 12) ?? ""}...`,
      );
      await loadRuns();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Network error while creating dry-run.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRunAction(
    run: LpBatchRunSummary,
    action: "VERIFY_DRY_RUN" | "COMMIT_FANOUT",
  ) {
    setSubmitting(true);
    setError(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(API_BASE, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          teamId,
          runId: run.id,
          manifestChecksumHex: run.manifestChecksumHex,
          expectedVersion: run.version,
        }),
      });
      const data = (await response.json()) as {
        run?: LpBatchRunSummary;
        rooms?: Array<{ roomSlug: string }>;
        error?: string;
      };
      if (!response.ok) {
        setError(data.error ?? `${action} failed (${response.status}).`);
        return;
      }
      setSuccessMessage(
        action === "VERIFY_DRY_RUN"
          ? `Manifest verified for ${run.fundName} (${run.quarterLabel}). Ready to commit.`
          : `Committed ${data.rooms?.length ?? run.lpCount} watermarked LP rooms for ${run.fundName}.`,
      );
      await loadRuns();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : `Network error during ${action}.`,
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDelete(runId: string) {
    setSubmitting(true);
    setError(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}&runId=${encodeURIComponent(runId)}`,
        { method: "DELETE" },
      );
      const data = (await response.json()) as { error?: string };
      if (!response.ok) {
        setError(data.error ?? `Delete failed (${response.status}).`);
        return;
      }
      setSuccessMessage(`Deleted batch room run ${runId}.`);
      await loadRuns();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Network error while deleting run.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section
      className="space-y-6 rounded-lg border border-slate-200 bg-white p-6 shadow-sm"
      data-testid="lp-batch-rooms-panel"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            LP Quarterly Reporting &amp; Batch Room Generator
          </h2>
          <p className="text-sm text-slate-600">
            1-click up to 500 watermarked LP rooms with mandatory SHA-256 CSV
            dry-run verification and R38 cover notes.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadRuns()}
          disabled={loading || submitting}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Refresh
        </button>
      </header>

      {health?.degraded ? (
        <div
          role="alert"
          className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
        >
          <strong>Degraded mode:</strong> Circuit breaker is{" "}
          {health.circuitState} ({health.recentFailures} recent failures). Some
          operations may return 503.
        </div>
      ) : null}

      {error ? (
        <div
          role="alert"
          className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800"
        >
          {error}
        </div>
      ) : null}

      {successMessage ? (
        <div
          role="status"
          className="rounded-md border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900"
        >
          {successMessage}
        </div>
      ) : null}

      <form onSubmit={(e) => void handleCreateDryRun(e)} className="space-y-4">
        <div className="grid gap-4 md:grid-cols-2">
          <label className="block text-sm font-medium text-slate-700">
            Fund Name
            <input
              type="text"
              value={fundName}
              onChange={(e) => setFundName(e.target.value)}
              required
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </label>
          <label className="block text-sm font-medium text-slate-700">
            Quarter Label
            <input
              type="text"
              value={quarterLabel}
              onChange={(e) => setQuarterLabel(e.target.value)}
              required
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </label>
        </div>

        <label className="block text-sm font-medium text-slate-700">
          LP Allocation Manifest (CSV with SHA-256 checksums)
          <textarea
            rows={5}
            value={csvPayload}
            onChange={(e) => setCsvPayload(e.target.value)}
            required
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
          />
        </label>

        <button
          type="submit"
          disabled={submitting}
          className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {submitting ? "Processing..." : "Create Dry-Run Manifest"}
        </button>
      </form>

      <div className="space-y-3">
        <h3 className="text-sm font-semibold text-slate-900">
          Recent Batch Runs
        </h3>
        {loading ? (
          <p className="text-sm text-slate-500">
            Loading LP batch room runs...
          </p>
        ) : runs.length === 0 ? (
          <div className="rounded-md border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">
            No LP batch room runs yet. Submit a CSV manifest above to generate a
            dry-run.
          </div>
        ) : (
          <ul className="divide-y divide-slate-200 rounded-md border border-slate-200">
            {runs.map((run) => (
              <li
                key={run.id}
                className="flex flex-wrap items-center justify-between gap-4 p-4"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-slate-900">
                      {run.fundName} ({run.quarterLabel})
                    </span>
                    <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                      {run.status}
                    </span>
                    <span className="text-xs text-slate-500">
                      v{run.version}
                    </span>
                  </div>
                  <p className="font-mono text-xs text-slate-500">
                    {run.lpCount} LP rooms · SHA-256:{" "}
                    {run.manifestChecksumHex.slice(0, 16)}
                    ...
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {run.status === "DRY_RUN" ? (
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() =>
                        void handleRunAction(run, "VERIFY_DRY_RUN")
                      }
                      className="rounded-md border border-blue-600 px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-50"
                    >
                      Verify Dry-Run
                    </button>
                  ) : null}

                  {run.status === "VERIFIED" ? (
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleRunAction(run, "COMMIT_FANOUT")}
                      className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      Commit Fanout
                    </button>
                  ) : null}

                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleDelete(run.id)}
                    className="rounded-md border border-red-300 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                  >
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
