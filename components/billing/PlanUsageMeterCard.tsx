"use client";

import React, { useCallback, useEffect, useState } from "react";

import { UNLIMITED_QUOTA } from "@/lib/usage-metering/plan-limits";
import { BillingProvider, UsageSummary } from "@/lib/usage-metering/types";

export interface PlanUsageMeterCardProps {
  teamId: string;
  initialSummary?: UsageSummary | null;
  onSelectUpgrade?: (
    provider: BillingProvider,
    targetTier: "PRO" | "AGENCY",
  ) => void;
}

type MeterCardStatus = "loading" | "error" | "ready";

interface MeterItem {
  key: string;
  label: string;
  used: number;
  limit: number;
}

const UPGRADE_PROVIDERS: ReadonlyArray<{
  id: BillingProvider;
  name: string;
}> = [
  { id: "RAZORPAY", name: "Razorpay" },
  { id: "LEMON_SQUEEZY", name: "Lemon Squeezy" },
  { id: "PADDLE", name: "Paddle" },
];

export function PlanUsageMeterCard({
  teamId,
  initialSummary = null,
  onSelectUpgrade,
}: PlanUsageMeterCardProps): React.ReactElement {
  const [summary, setSummary] = useState<UsageSummary | null>(initialSummary);
  const [status, setStatus] = useState<MeterCardStatus>(
    initialSummary ? "ready" : "loading",
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const loadUsage = useCallback(async (): Promise<void> => {
    setStatus("loading");
    setErrorMessage(null);
    try {
      const response = await fetch(
        `/api/v2/teams/${encodeURIComponent(teamId)}/billing/usage`,
        {
          method: "GET",
          headers: {
            accept: "application/json",
          },
        },
      );

      if (!response.ok) {
        const errBody = (await response.json().catch(() => ({}))) as {
          error?: { message?: string };
        };
        setStatus("error");
        setErrorMessage(
          errBody.error?.message ?? "Failed to load plan usage metrics.",
        );
        return;
      }

      const data = (await response.json()) as UsageSummary;
      setSummary(data);
      setStatus("ready");
    } catch {
      setStatus("error");
      setErrorMessage("Network error while loading plan usage metrics.");
    }
  }, [teamId]);

  useEffect(() => {
    if (!initialSummary) {
      void loadUsage();
    }
  }, [initialSummary, loadUsage]);

  if (status === "loading") {
    return (
      <section
        aria-label="Plan usage loading"
        aria-busy="true"
        className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm"
      >
        <div className="h-5 w-40 animate-pulse rounded bg-slate-200" />
        <div className="mt-4 space-y-3">
          <div className="h-3 w-full animate-pulse rounded bg-slate-100" />
          <div className="h-3 w-5/6 animate-pulse rounded bg-slate-100" />
          <div className="h-3 w-4/6 animate-pulse rounded bg-slate-100" />
        </div>
      </section>
    );
  }

  if (status === "error" || !summary) {
    return (
      <section
        role="alert"
        aria-live="assertive"
        className="rounded-xl border border-red-200 bg-red-50 p-6"
      >
        <h2 className="text-base font-semibold text-red-900">
          Usage Unavailable
        </h2>
        <p className="mt-1 text-sm text-red-800">
          {errorMessage ?? "Unable to load usage summary."}
        </p>
        <button
          type="button"
          onClick={() => void loadUsage()}
          className="mt-3 rounded-md bg-red-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-900 focus:outline-none focus:ring-2 focus:ring-red-500"
        >
          Retry
        </button>
      </section>
    );
  }

  const meters: MeterItem[] = [
    {
      key: "links",
      label: "Trackable Links",
      used: summary.usage.links,
      limit: summary.limits.links,
    },
    {
      key: "documents",
      label: "Documents",
      used: summary.usage.documents,
      limit: summary.limits.documents,
    },
    {
      key: "datarooms",
      label: "Data Rooms",
      used: summary.usage.datarooms,
      limit: summary.limits.datarooms,
    },
    {
      key: "aiCredits",
      label: "AI Credits",
      used: summary.usage.aiCredits,
      limit: summary.limits.aiCredits,
    },
  ];

  const nextTier: "PRO" | "AGENCY" =
    summary.planTier === "FREE" ? "PRO" : "AGENCY";

  return (
    <section
      aria-labelledby="plan-usage-meter-heading"
      className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2
            id="plan-usage-meter-heading"
            className="text-lg font-semibold text-slate-900"
          >
            Plan &amp; Usage Metering
          </h2>
          <p className="text-sm text-slate-600">
            Current tier:{" "}
            <span className="font-semibold text-slate-900">
              {summary.planTier}
            </span>
            {summary.billingProvider ? ` (${summary.billingProvider})` : ""}
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadUsage()}
          className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-slate-400"
        >
          Refresh
        </button>
      </div>

      <div className="mt-5 space-y-4">
        {meters.map((meter) => {
          const isUnlimited = meter.limit === UNLIMITED_QUOTA;
          const pct = isUnlimited
            ? 0
            : meter.limit === 0
              ? meter.used > 0
                ? 100
                : 0
              : Math.min(100, Math.round((meter.used / meter.limit) * 100));
          const isAtLimit =
            !isUnlimited && meter.limit > 0 && meter.used >= meter.limit;

          return (
            <div key={meter.key}>
              <div className="mb-1 flex items-center justify-between text-sm">
                <span className="font-medium text-slate-700">
                  {meter.label}
                </span>
                <span className="text-slate-600">
                  {isUnlimited
                    ? `${meter.used} / Unlimited`
                    : `${meter.used} / ${meter.limit}`}
                </span>
              </div>
              <div
                role="progressbar"
                aria-label={meter.label}
                aria-valuemin={0}
                aria-valuemax={isUnlimited ? meter.used : meter.limit}
                aria-valuenow={meter.used}
                className="h-2 w-full overflow-hidden rounded-full bg-slate-100"
              >
                <div
                  className={
                    isAtLimit
                      ? "h-full rounded-full bg-amber-600 transition-all"
                      : "h-full rounded-full bg-slate-900 transition-all"
                  }
                  style={{ width: `${isUnlimited ? 100 : pct}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>

      {summary.upgradeNeeded ? (
        <div
          role="alert"
          aria-live="polite"
          className="mt-6 rounded-lg border border-amber-300 bg-amber-50 p-4"
        >
          <h3 className="text-sm font-semibold text-amber-900">
            Upgrade to {nextTier} to Unlock Higher Quotas
          </h3>
          <p className="mt-1 text-sm text-amber-800">
            One or more plan limits have been reached. Choose your preferred
            billing provider:
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            {UPGRADE_PROVIDERS.map((provider) => (
              <button
                key={provider.id}
                type="button"
                onClick={() => onSelectUpgrade?.(provider.id, nextTier)}
                className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-slate-500"
              >
                Pay with {provider.name}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div
          role="status"
          className="mt-6 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900"
        >
          All metered quotas are within your {summary.planTier} plan limits.
        </div>
      )}
    </section>
  );
}

export default PlanUsageMeterCard;
