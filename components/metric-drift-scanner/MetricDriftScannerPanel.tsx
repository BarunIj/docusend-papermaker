"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import type {
  MetricCurrency,
  MetricDriftScanRecord,
  MetricDriftStatus,
  MetricPeriod,
} from "@/lib/metric-drift-scanner/types";

const API_BASE = "/api/v2/docusend_papermaker/metric-drift-scanner";

const CURRENCIES: MetricCurrency[] = [
  "USD",
  "EUR",
  "GBP",
  "INR",
  "CAD",
  "AUD",
  "JPY",
];

const PERIODS: MetricPeriod[] = ["ANNUAL", "QUARTERLY", "MONTHLY"];

const STATUS_BADGE_CLASSES: Record<MetricDriftStatus, string> = {
  CONTRADICTION: "bg-red-100 text-red-800 border-red-200",
  CONSISTENT: "bg-emerald-100 text-emerald-800 border-emerald-200",
  REVIEWED: "bg-blue-100 text-blue-800 border-blue-200",
  DEGRADED: "bg-amber-100 text-amber-800 border-amber-200",
};

interface ApiListResponse {
  scans?: MetricDriftScanRecord[];
  degraded?: boolean;
  error?: { code?: string; message?: string };
}

interface ApiMutationResponse {
  scan?: MetricDriftScanRecord;
  degraded?: boolean;
  idempotentReplay?: boolean;
  error?: { code?: string; message?: string };
}

export function MetricDriftScannerPanel({ teamId }: { teamId: string }) {
  const [scans, setScans] = useState<MetricDriftScanRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [degraded, setDegraded] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const [metricName, setMetricName] = useState("");
  const [sourceDocId, setSourceDocId] = useState("");
  const [comparisonDocId, setComparisonDocId] = useState("");
  const [sourceValue, setSourceValue] = useState("");
  const [sourceCurrency, setSourceCurrency] = useState<MetricCurrency>("USD");
  const [sourcePeriod, setSourcePeriod] = useState<MetricPeriod>("ANNUAL");
  const [comparisonValue, setComparisonValue] = useState("");
  const [comparisonCurrency, setComparisonCurrency] =
    useState<MetricCurrency>("USD");
  const [comparisonPeriod, setComparisonPeriod] =
    useState<MetricPeriod>("ANNUAL");
  const [notes, setNotes] = useState("");

  const loadScans = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const url = `${API_BASE}?teamId=${encodeURIComponent(teamId)}`;
      const response = await fetch(url, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });
      const payload = (await response.json()) as ApiListResponse;
      if (!response.ok) {
        setError(
          payload.error?.message ??
            `Failed to load scans (${response.status}).`,
        );
        return;
      }
      setScans(Array.isArray(payload.scans) ? payload.scans : []);
      setDegraded(Boolean(payload.degraded));
    } catch {
      setError("Network error while loading metric drift scans.");
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadScans();
  }, [loadScans]);

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setNotice(null);

    const parsedSource = Number(sourceValue);
    const parsedComparison = Number(comparisonValue);
    if (!Number.isFinite(parsedSource) || !Number.isFinite(parsedComparison)) {
      setError("Source and comparison metric values must be finite numbers.");
      return;
    }

    setSubmitting(true);
    try {
      const idempotencyKey =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `scan_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

      const response = await fetch(API_BASE, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          idempotencyKey,
          metricName: metricName.trim(),
          sourceDocId: sourceDocId.trim(),
          comparisonDocId: comparisonDocId.trim(),
          sourceObservation: {
            value: parsedSource,
            currency: sourceCurrency,
            period: sourcePeriod,
          },
          comparisonObservation: {
            value: parsedComparison,
            currency: comparisonCurrency,
            period: comparisonPeriod,
          },
          ...(notes.trim() ? { notes: notes.trim() } : {}),
        }),
      });

      const payload = (await response.json()) as ApiMutationResponse;
      if (!response.ok) {
        setError(
          payload.error?.message ??
            `Failed to create metric drift scan (${response.status}).`,
        );
        return;
      }

      if (payload.scan) {
        setScans((prev) => {
          const exists = prev.some((item) => item.id === payload.scan?.id);
          if (exists) {
            return prev.map((item) =>
              item.id === payload.scan?.id ? payload.scan : item,
            );
          }
          return [payload.scan as MetricDriftScanRecord, ...prev];
        });
      }

      if (payload.degraded) {
        setDegraded(true);
        setNotice(
          "Scanner is operating in degraded mode due to downstream circuit breaker protection.",
        );
      } else if (payload.idempotentReplay) {
        setNotice("Existing scan returned (idempotent replay).");
      } else {
        setNotice("Metric drift scan created successfully.");
      }

      setMetricName("");
      setSourceDocId("");
      setComparisonDocId("");
      setSourceValue("");
      setComparisonValue("");
      setNotes("");
    } catch {
      setError("Network error while creating metric drift scan.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleUpdateStatus(
    scan: MetricDriftScanRecord,
    nextStatus: MetricDriftStatus,
  ) {
    setBusyId(scan.id);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(API_BASE, {
        method: "PATCH",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          id: scan.id,
          expectedVersion: scan.version,
          status: nextStatus,
        }),
      });

      const payload = (await response.json()) as ApiMutationResponse;
      if (!response.ok) {
        setError(
          payload.error?.message ??
            `Failed to update scan status (${response.status}).`,
        );
        return;
      }

      if (payload.scan) {
        setScans((prev) =>
          prev.map((item) =>
            item.id === payload.scan?.id
              ? (payload.scan as MetricDriftScanRecord)
              : item,
          ),
        );
        setNotice(`Scan marked as ${nextStatus}.`);
      }
    } catch {
      setError("Network error while updating scan status.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(scan: MetricDriftScanRecord) {
    setBusyId(scan.id);
    setError(null);
    setNotice(null);
    try {
      const url = `${API_BASE}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(scan.id)}`;
      const response = await fetch(url, {
        method: "DELETE",
        credentials: "same-origin",
        cache: "no-store",
      });

      const payload = (await response.json()) as ApiMutationResponse;
      if (!response.ok) {
        setError(
          payload.error?.message ??
            `Failed to delete scan (${response.status}).`,
        );
        return;
      }

      setScans((prev) => prev.filter((item) => item.id !== scan.id));
      setNotice("Scan deleted.");
    } catch {
      setError("Network error while deleting scan.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section
      className="space-y-6 rounded-lg border border-slate-200 bg-white p-6 shadow-sm"
      aria-label="Cross-Document Contradiction and Metric Drift Scanner"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Cross-Document Contradiction &amp; Metric Drift Scanner
          </h2>
          <p className="text-sm text-slate-600">
            Normalizes currencies and reporting periods to annual USD and flags
            variances above 5%.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadScans()}
          disabled={loading}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          {loading ? "Refreshing..." : "Refresh"}
        </button>
      </div>

      {degraded && (
        <div
          role="status"
          className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          Degraded mode active: downstream storage circuit breaker is open for
          this team. Results may be incomplete.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-md border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900"
        >
          {error}
        </div>
      )}

      {notice && !error && (
        <div
          role="status"
          className="rounded-md border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
        >
          {notice}
        </div>
      )}

      <form
        onSubmit={(event) => void handleCreate(event)}
        className="space-y-4 rounded-md border border-slate-200 bg-slate-50 p-4"
      >
        <h3 className="text-sm font-semibold text-slate-900">New Drift Scan</h3>
        <div className="grid gap-3 md:grid-cols-3">
          <label className="block text-xs font-medium text-slate-700">
            Metric Name
            <input
              required
              type="text"
              value={metricName}
              onChange={(e) => setMetricName(e.target.value)}
              placeholder="ARR"
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
            />
          </label>
          <label className="block text-xs font-medium text-slate-700">
            Source Document ID
            <input
              required
              type="text"
              value={sourceDocId}
              onChange={(e) => setSourceDocId(e.target.value)}
              placeholder="doc_deck_q4"
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
            />
          </label>
          <label className="block text-xs font-medium text-slate-700">
            Comparison Document ID
            <input
              required
              type="text"
              value={comparisonDocId}
              onChange={(e) => setComparisonDocId(e.target.value)}
              placeholder="doc_audit_fy"
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
            />
          </label>
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <div className="grid grid-cols-3 gap-2">
            <label className="block text-xs font-medium text-slate-700">
              Source Value
              <input
                required
                type="number"
                step="any"
                value={sourceValue}
                onChange={(e) => setSourceValue(e.target.value)}
                placeholder="1000000"
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
              />
            </label>
            <label className="block text-xs font-medium text-slate-700">
              Currency
              <select
                value={sourceCurrency}
                onChange={(e) =>
                  setSourceCurrency(e.target.value as MetricCurrency)
                }
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900"
              >
                {CURRENCIES.map((cur) => (
                  <option key={cur} value={cur}>
                    {cur}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-xs font-medium text-slate-700">
              Period
              <select
                value={sourcePeriod}
                onChange={(e) =>
                  setSourcePeriod(e.target.value as MetricPeriod)
                }
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900"
              >
                {PERIODS.map((per) => (
                  <option key={per} value={per}>
                    {per}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <label className="block text-xs font-medium text-slate-700">
              Comparison Value
              <input
                required
                type="number"
                step="any"
                value={comparisonValue}
                onChange={(e) => setComparisonValue(e.target.value)}
                placeholder="900000"
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
              />
            </label>
            <label className="block text-xs font-medium text-slate-700">
              Currency
              <select
                value={comparisonCurrency}
                onChange={(e) =>
                  setComparisonCurrency(e.target.value as MetricCurrency)
                }
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900"
              >
                {CURRENCIES.map((cur) => (
                  <option key={cur} value={cur}>
                    {cur}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-xs font-medium text-slate-700">
              Period
              <select
                value={comparisonPeriod}
                onChange={(e) =>
                  setComparisonPeriod(e.target.value as MetricPeriod)
                }
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900"
              >
                {PERIODS.map((per) => (
                  <option key={per} value={per}>
                    {per}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>

        <label className="block text-xs font-medium text-slate-700">
          Notes (optional)
          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Context for variance review"
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
          />
        </label>

        <button
          type="submit"
          disabled={submitting}
          className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {submitting ? "Scanning..." : "Run Drift Scan"}
        </button>
      </form>

      {loading ? (
        <div className="py-8 text-center text-sm text-slate-500">
          Loading metric drift scans...
        </div>
      ) : scans.length === 0 ? (
        <div className="rounded-md border border-dashed border-slate-300 py-8 text-center text-sm text-slate-500">
          No metric drift scans recorded for this team yet.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
            <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-600">
              <tr>
                <th className="px-3 py-2">Metric</th>
                <th className="px-3 py-2">Documents</th>
                <th className="px-3 py-2">Variance</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Version</th>
                <th className="px-3 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {scans.map((scan) => (
                <tr key={scan.id}>
                  <td className="px-3 py-2 font-medium text-slate-900">
                    {scan.metricName}
                  </td>
                  <td className="px-3 py-2 text-slate-600">
                    {scan.sourceDocId} vs {scan.comparisonDocId}
                  </td>
                  <td className="px-3 py-2 font-mono text-slate-800">
                    {scan.variancePct.toFixed(2)}%
                  </td>
                  <td className="px-3 py-2">
                    <span
                      className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${STATUS_BADGE_CLASSES[scan.status]}`}
                    >
                      {scan.status}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-slate-600">v{scan.version}</td>
                  <td className="px-3 py-2 text-right">
                    <div className="inline-flex gap-2">
                      {scan.status !== "REVIEWED" && (
                        <button
                          type="button"
                          disabled={busyId === scan.id}
                          onClick={() =>
                            void handleUpdateStatus(scan, "REVIEWED")
                          }
                          className="rounded border border-blue-300 px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-50"
                        >
                          Mark Reviewed
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busyId === scan.id}
                        onClick={() => void handleDelete(scan)}
                        className="rounded border border-red-300 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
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
