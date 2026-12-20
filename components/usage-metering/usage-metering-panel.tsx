"use client";

import React, { useCallback, useEffect, useId, useState } from "react";

import type {
  FirstLinkOnboardingResult,
  UsageMetric,
  UsageSummary,
} from "@/lib/usage-metering/types";

export interface UsageMeteringPanelProps {
  teamId: string;
}

interface ApiErrorBody {
  error?: {
    code?: string;
    message?: string;
  };
  message?: string;
}

const METRIC_LABELS: Record<UsageMetric, string> = {
  links: "Tracked Links",
  documents: "Uploaded Documents",
  datarooms: "Data Rooms",
  aiCredits: "AI Credits",
};

const METRIC_OPTIONS: UsageMetric[] = [
  "links",
  "documents",
  "datarooms",
  "aiCredits",
];

function extractErrorMessage(payload: unknown, fallback: string): string {
  if (payload && typeof payload === "object") {
    const record = payload as ApiErrorBody;
    if (record.error?.message) return record.error.message;
    if (record.message) return record.message;
  }
  return fallback;
}

function makeIdempotencyKey(prefix: string): string {
  const randomPart =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${randomPart}`;
}

export function UsageMeteringPanel({
  teamId,
}: UsageMeteringPanelProps): React.ReactElement {
  const idPrefix = useId();

  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [degraded, setDegraded] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const [metric, setMetric] = useState<UsageMetric>("links");
  const [delta, setDelta] = useState<number>(1);
  const [eventIdempotencyKey, setEventIdempotencyKey] = useState<string>("");
  const [recordingEvent, setRecordingEvent] = useState<boolean>(false);

  const [documentTitle, setDocumentTitle] = useState<string>(
    "Series A Pitch Deck",
  );
  const [fileName, setFileName] = useState<string>("pitch-deck.pdf");
  const [fileSizeBytes, setFileSizeBytes] = useState<number>(245760);
  const [creatingFirstLink, setCreatingFirstLink] = useState<boolean>(false);
  const [firstLinkResult, setFirstLinkResult] =
    useState<FirstLinkOnboardingResult | null>(null);

  const usageEndpoint = `/api/v2/teams/${encodeURIComponent(teamId)}/billing/usage`;
  const firstLinkEndpoint = `/api/v2/teams/${encodeURIComponent(teamId)}/onboarding/first-link`;

  const loadUsageSummary = useCallback(async () => {
    setLoading(true);
    setDegraded(false);
    setErrorMessage(null);

    try {
      const response = await fetch(usageEndpoint, {
        method: "GET",
        credentials: "include",
        headers: { accept: "application/json" },
      });

      let payload: unknown = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }

      if (response.status === 503) {
        setDegraded(true);
        setSummary(null);
        setErrorMessage(
          extractErrorMessage(
            payload,
            "Usage metering backend is temporarily unavailable (HTTP 503). Retry shortly.",
          ),
        );
        return;
      }

      if (!response.ok) {
        setSummary(null);
        setErrorMessage(
          extractErrorMessage(
            payload,
            `Failed to load usage summary (HTTP ${response.status}).`,
          ),
        );
        return;
      }

      setSummary(payload as UsageSummary);
    } catch (error) {
      setSummary(null);
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Network error while loading usage summary.",
      );
    } finally {
      setLoading(false);
    }
  }, [usageEndpoint]);

  useEffect(() => {
    void loadUsageSummary();
  }, [loadUsageSummary]);

  async function handleRecordUsageEvent(
    event: React.FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault();
    setRecordingEvent(true);
    setDegraded(false);
    setErrorMessage(null);
    setSuccessMessage(null);

    const idempotencyKey =
      eventIdempotencyKey.trim() || makeIdempotencyKey("usage");

    try {
      const response = await fetch(usageEndpoint, {
        method: "POST",
        credentials: "include",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          metric,
          delta: Number.isFinite(delta) ? Math.max(1, Math.trunc(delta)) : 1,
          idempotencyKey,
        }),
      });

      let payload: unknown = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }

      if (response.status === 503) {
        setDegraded(true);
        setErrorMessage(
          extractErrorMessage(
            payload,
            "Usage metering write endpoint is in degraded mode (HTTP 503).",
          ),
        );
        return;
      }

      if (!response.ok) {
        setErrorMessage(
          extractErrorMessage(
            payload,
            `Failed to record usage event (HTTP ${response.status}).`,
          ),
        );
        return;
      }

      setSuccessMessage(
        `Recorded +${Math.max(1, Math.trunc(delta))} for ${METRIC_LABELS[metric]} (key: ${idempotencyKey}).`,
      );
      setEventIdempotencyKey("");
      await loadUsageSummary();
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Network error while recording usage event.",
      );
    } finally {
      setRecordingEvent(false);
    }
  }

  async function handleCreateFirstLink(
    event: React.FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault();
    setCreatingFirstLink(true);
    setDegraded(false);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const response = await fetch(firstLinkEndpoint, {
        method: "POST",
        credentials: "include",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          documentTitle: documentTitle.trim(),
          fileName: fileName.trim() || undefined,
          fileSizeBytes: Number.isFinite(fileSizeBytes)
            ? Math.max(1, Math.trunc(fileSizeBytes))
            : 1024,
          idempotencyKey: makeIdempotencyKey("first-link"),
        }),
      });

      let payload: unknown = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }

      if (response.status === 503) {
        setDegraded(true);
        setErrorMessage(
          extractErrorMessage(
            payload,
            "Onboarding first-link service is temporarily degraded (HTTP 503).",
          ),
        );
        return;
      }

      if (!response.ok) {
        setErrorMessage(
          extractErrorMessage(
            payload,
            `Failed to create quick-start first link (HTTP ${response.status}).`,
          ),
        );
        return;
      }

      const result = payload as FirstLinkOnboardingResult;
      setFirstLinkResult(result);
      setSuccessMessage(
        `Created first link "${result.linkSlug}" in ${result.timing.elapsedMs}ms (target ${result.timing.targetMs}ms).`,
      );
      await loadUsageSummary();
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Network error while creating quick-start first link.",
      );
    } finally {
      setCreatingFirstLink(false);
    }
  }

  const hasZeroUsage =
    summary !== null &&
    summary.usage.links === 0 &&
    summary.usage.documents === 0 &&
    summary.usage.datarooms === 0 &&
    summary.usage.aiCredits === 0;

  return (
    <section
      aria-label="Usage Metering and Frictionless Onboarding"
      aria-busy={loading || recordingEvent || creatingFirstLink}
      className="space-y-6 rounded-lg border border-slate-200 bg-white p-6 shadow-sm"
    >
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            ISSUE1-F10 — Usage Metering &amp; First-Link Onboarding
          </h2>
          <p className="text-sm text-slate-600">
            Team <code className="rounded bg-slate-100 px-1">{teamId}</code>{" "}
            quota utilization, alternative payment providers (Razorpay, Lemon
            Squeezy, Paddle), and quick-start first-link activation.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadUsageSummary()}
          disabled={loading}
          aria-label="Refresh usage summary"
          className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          {loading ? "Refreshing..." : "Refresh Usage"}
        </button>
      </header>

      {degraded && (
        <div
          role="alert"
          aria-live="assertive"
          className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
        >
          <strong>Degraded Mode (503):</strong>{" "}
          {errorMessage ??
            "Usage metering service is temporarily unavailable. Actions will retry once the provider recovers."}
        </div>
      )}

      {!degraded && errorMessage && (
        <div
          role="alert"
          aria-live="assertive"
          className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800"
        >
          {errorMessage}
        </div>
      )}

      {successMessage && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800"
        >
          {successMessage}
        </div>
      )}

      {loading ? (
        <div
          role="status"
          aria-live="polite"
          className="rounded-md border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600"
        >
          Loading usage metering summary for team {teamId}...
        </div>
      ) : summary ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span className="rounded-full bg-slate-900 px-3 py-1 font-medium text-white">
              Plan: {summary.planTier}
            </span>
            <span className="rounded-full bg-slate-100 px-3 py-1 text-slate-700">
              Provider: {summary.billingProvider ?? "Not connected"}
            </span>
            {summary.upgradeNeeded && (
              <span
                role="status"
                className="rounded-full bg-amber-100 px-3 py-1 font-medium text-amber-900"
              >
                Upgrade Recommended
              </span>
            )}
            <span className="text-slate-500">v{summary.version}</span>
          </div>

          {hasZeroUsage && (
            <p className="rounded-md border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600">
              No metered usage recorded yet for this team. Use the quick-start
              form below to create your first tracked link in seconds.
            </p>
          )}

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {METRIC_OPTIONS.map((key) => {
              const used = summary.usage[key];
              const limit = summary.limits[key];
              const pct =
                limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;

              return (
                <div
                  key={key}
                  className="rounded-md border border-slate-200 bg-slate-50 p-4"
                >
                  <div className="text-xs font-medium uppercase tracking-wide text-slate-500">
                    {METRIC_LABELS[key]}
                  </div>
                  <div className="mt-1 text-xl font-semibold text-slate-900">
                    {used} / {limit}
                  </div>
                  <div
                    role="progressbar"
                    aria-label={`${METRIC_LABELS[key]} quota usage`}
                    aria-valuenow={used}
                    aria-valuemin={0}
                    aria-valuemax={limit}
                    className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-200"
                  >
                    <div
                      className={`h-full transition-all ${
                        pct >= 90 ? "bg-red-600" : "bg-slate-900"
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <div className="mt-1 text-xs text-slate-500">{pct}% used</div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div
          role="status"
          className="rounded-md border border-dashed border-slate-300 bg-slate-50 p-4 text-sm text-slate-600"
        >
          No usage summary is currently available for team {teamId}.
        </div>
      )}

      <div className="grid gap-6 md:grid-cols-2">
        <form
          onSubmit={(e) => void handleRecordUsageEvent(e)}
          aria-label="Record usage event"
          className="space-y-4 rounded-md border border-slate-200 p-4"
        >
          <h3 className="text-sm font-semibold text-slate-900">
            Record Usage Event
          </h3>

          <div>
            <label
              htmlFor={`${idPrefix}-metric`}
              className="block text-xs font-medium text-slate-700"
            >
              Metric
            </label>
            <select
              id={`${idPrefix}-metric`}
              value={metric}
              onChange={(e) => setMetric(e.target.value as UsageMetric)}
              className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
            >
              {METRIC_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {METRIC_LABELS[opt]} ({opt})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor={`${idPrefix}-delta`}
              className="block text-xs font-medium text-slate-700"
            >
              Quantity Delta
            </label>
            <input
              id={`${idPrefix}-delta`}
              type="number"
              min={1}
              value={delta}
              onChange={(e) => setDelta(Number(e.target.value))}
              className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
              required
            />
          </div>

          <div>
            <label
              htmlFor={`${idPrefix}-idempotency`}
              className="block text-xs font-medium text-slate-700"
            >
              Idempotency Key (optional)
            </label>
            <input
              id={`${idPrefix}-idempotency`}
              type="text"
              value={eventIdempotencyKey}
              onChange={(e) => setEventIdempotencyKey(e.target.value)}
              placeholder="Auto-generated if left blank"
              className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
            />
          </div>

          <button
            type="submit"
            disabled={recordingEvent}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {recordingEvent ? "Recording..." : "Record Usage Event"}
          </button>
        </form>

        <form
          onSubmit={(e) => void handleCreateFirstLink(e)}
          aria-label="Quick-start first link onboarding"
          className="space-y-4 rounded-md border border-slate-200 p-4"
        >
          <h3 className="text-sm font-semibold text-slate-900">
            Quick-Start First Link
          </h3>

          <div>
            <label
              htmlFor={`${idPrefix}-doc-title`}
              className="block text-xs font-medium text-slate-700"
            >
              Document Title
            </label>
            <input
              id={`${idPrefix}-doc-title`}
              type="text"
              value={documentTitle}
              onChange={(e) => setDocumentTitle(e.target.value)}
              className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
              required
            />
          </div>

          <div>
            <label
              htmlFor={`${idPrefix}-file-name`}
              className="block text-xs font-medium text-slate-700"
            >
              File Name
            </label>
            <input
              id={`${idPrefix}-file-name`}
              type="text"
              value={fileName}
              onChange={(e) => setFileName(e.target.value)}
              className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
            />
          </div>

          <div>
            <label
              htmlFor={`${idPrefix}-file-size`}
              className="block text-xs font-medium text-slate-700"
            >
              File Size (bytes)
            </label>
            <input
              id={`${idPrefix}-file-size`}
              type="number"
              min={1}
              value={fileSizeBytes}
              onChange={(e) => setFileSizeBytes(Number(e.target.value))}
              className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
              required
            />
          </div>

          <button
            type="submit"
            disabled={creatingFirstLink || !documentTitle.trim()}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {creatingFirstLink
              ? "Creating First Link..."
              : "Create Quick-Start Link"}
          </button>

          {firstLinkResult && (
            <div
              role="status"
              aria-live="polite"
              className="rounded-md border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700"
            >
              <div>
                <strong>Share URL:</strong>{" "}
                <span className="break-all">{firstLinkResult.shareUrl}</span>
              </div>
              <div className="mt-1">
                <strong>Slug:</strong> {firstLinkResult.linkSlug} ·{" "}
                <strong>Elapsed:</strong> {firstLinkResult.timing.elapsedMs}ms (
                {firstLinkResult.timing.withinTarget
                  ? "within target"
                  : "over target"}
                )
              </div>
            </div>
          )}
        </form>
      </div>
    </section>
  );
}
