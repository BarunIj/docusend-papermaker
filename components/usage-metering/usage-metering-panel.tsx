"use client";

import React, { useCallback, useEffect, useState } from "react";

import type { UsageMetric, UsageSummary } from "@/lib/usage-metering/types";

import {
  FirstLinkWizard,
  type ShareableDocument,
} from "@/components/onboarding/FirstLinkWizard";

export interface UsageMeteringPanelProps {
  documents: ShareableDocument[];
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

export function UsageMeteringPanel({
  teamId,
  documents,
}: UsageMeteringPanelProps): React.ReactElement {
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [degraded, setDegraded] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const usageEndpoint = `/api/v2/teams/${encodeURIComponent(teamId)}/billing/usage`;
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

  const hasZeroUsage =
    summary !== null &&
    summary.usage.links === 0 &&
    summary.usage.documents === 0 &&
    summary.usage.datarooms === 0 &&
    summary.usage.aiCredits === 0;

  return (
    <section
      aria-label="Usage Metering and Frictionless Onboarding"
      aria-busy={loading}
      className="space-y-6 rounded-lg border border-slate-200 bg-white p-6 shadow-sm"
    >
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Usage Metering &amp; First-Link Onboarding
          </h2>
          <p className="text-sm text-slate-600">
            Review usage and share one of your uploaded documents.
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
                    {used} / {limit < 0 ? "Unlimited" : limit}
                  </div>
                  <div
                    role="progressbar"
                    aria-label={`${METRIC_LABELS[key]} quota usage`}
                    aria-valuenow={
                      limit > 0 ? Math.min(used, limit) : undefined
                    }
                    aria-valuemin={0}
                    aria-valuemax={limit > 0 ? limit : undefined}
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

      <FirstLinkWizard
        teamId={teamId}
        documents={documents}
        onCreated={() => void loadUsageSummary()}
      />
    </section>
  );
}
