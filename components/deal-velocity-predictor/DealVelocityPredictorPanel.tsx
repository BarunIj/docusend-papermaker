"use client";

import React, { useCallback, useEffect, useState } from "react";

type DealVelocityStatus = "ACTIVE" | "CLOSED_WON" | "STALLED" | "DEGRADED";

interface PredictionItem {
  id: string;
  teamId: string;
  idempotencyKey: string;
  dealId: string;
  closeProbabilityPct: number;
  estimatedDaysToClose: number;
  bayesianPriorUsed: boolean;
  status: DealVelocityStatus;
  version: number;
  auditChecksum: string;
  payloadJson: {
    survivalScore?: number;
    stakeholderDepthFactor?: number;
    readinessTier?: "HIGH" | "MEDIUM" | "LOW";
    degradedReason?: string;
    notes?: string;
  };
  createdAt: string;
  updatedAt: string;
}

const API_BASE = "/api/v2/docusend_papermaker/deal-velocity-predictor";

const STATUS_BADGE_CLASSES: Record<DealVelocityStatus, string> = {
  ACTIVE: "bg-blue-50 text-blue-700 border-blue-200",
  CLOSED_WON: "bg-emerald-50 text-emerald-700 border-emerald-200",
  STALLED: "bg-amber-50 text-amber-700 border-amber-200",
  DEGRADED: "bg-red-50 text-red-700 border-red-200",
};

export function DealVelocityPredictorPanel({ teamId }: { teamId: string }) {
  const [items, setItems] = useState<PredictionItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [degradedBanner, setDegradedBanner] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const [dealId, setDealId] = useState("");
  const [stakeholderCount, setStakeholderCount] = useState(3);
  const [executiveSponsorEngaged, setExecutiveSponsorEngaged] = useState(true);
  const [legalReviewStarted, setLegalReviewStarted] = useState(false);
  const [documentViewsCount, setDocumentViewsCount] = useState(12);
  const [avgResponseHours, setAvgResponseHours] = useState(14);
  const [redlineRounds, setRedlineRounds] = useState(1);
  const [historicalSampleSize, setHistoricalSampleSize] = useState(6);
  const [notes, setNotes] = useState("");

  const loadPredictions = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          credentials: "include",
          cache: "no-store",
        },
      );
      const data = await response.json();
      if (!response.ok) {
        if (response.status === 503) {
          setDegradedBanner(
            data?.message ??
              "Predictor is temporarily operating in degraded mode.",
          );
        } else {
          setErrorMessage(data?.message ?? "Failed to load predictions.");
        }
        setItems([]);
        return;
      }
      const nextItems: PredictionItem[] = Array.isArray(data?.items)
        ? data.items
        : [];
      setItems(nextItems);
      const hasDegraded = nextItems.some((item) => item.status === "DEGRADED");
      setDegradedBanner(
        hasDegraded
          ? "One or more predictions were generated in degraded fallback mode."
          : null,
      );
    } catch {
      setErrorMessage("Network error while loading deal velocity predictions.");
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadPredictions();
  }, [loadPredictions]);

  async function handleCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dealId.trim()) {
      setErrorMessage("Deal ID is required.");
      return;
    }
    setSubmitting(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const idempotencyKey = `f49-${dealId.trim()}-${Date.now()}`;
      const response = await fetch(API_BASE, {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          idempotencyKey,
          dealId: dealId.trim(),
          signals: {
            stakeholderCount: Number(stakeholderCount),
            executiveSponsorEngaged,
            legalReviewStarted,
            documentViewsCount: Number(documentViewsCount),
            avgResponseHours: Number(avgResponseHours),
            redlineRounds: Number(redlineRounds),
            historicalSampleSize: Number(historicalSampleSize),
          },
          ...(notes.trim() ? { notes: notes.trim() } : {}),
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        setErrorMessage(data?.message ?? "Failed to create prediction.");
        return;
      }
      if (data?.degraded) {
        setDegradedBanner(
          "Circuit breaker is open: prediction returned in DEGRADED fallback mode.",
        );
      } else {
        setSuccessMessage(
          data?.deduplicated
            ? "Existing prediction returned (idempotent deduplication)."
            : "Deal velocity prediction created.",
        );
      }
      setDealId("");
      setNotes("");
      await loadPredictions();
    } catch {
      setErrorMessage("Network error while creating prediction.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleUpdateStatus(
    item: PredictionItem,
    nextStatus: DealVelocityStatus,
  ) {
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(API_BASE, {
        method: "PATCH",
        credentials: "include",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          id: item.id,
          expectedVersion: item.version,
          status: nextStatus,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        setErrorMessage(data?.message ?? "Failed to update prediction status.");
        return;
      }
      setSuccessMessage(`Updated ${item.dealId} status to ${nextStatus}.`);
      await loadPredictions();
    } catch {
      setErrorMessage("Network error while updating prediction status.");
    }
  }

  async function handleDelete(item: PredictionItem) {
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(item.id)}`,
        {
          method: "DELETE",
          credentials: "include",
          cache: "no-store",
        },
      );
      const data = await response.json();
      if (!response.ok) {
        setErrorMessage(data?.message ?? "Failed to delete prediction.");
        return;
      }
      setSuccessMessage(`Deleted prediction for ${item.dealId}.`);
      await loadPredictions();
    } catch {
      setErrorMessage("Network error while deleting prediction.");
    }
  }

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Deal Velocity &amp; Term-Sheet Readiness Predictor
          </h2>
          <p className="text-xs text-slate-500">
            R35-F49 &middot; Bayesian prior calibration &amp; multi-stakeholder
            survival scoring (non-PII signals)
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadPredictions()}
          disabled={loading}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          {loading ? "Refreshing..." : "Refresh"}
        </button>
      </div>

      {degradedBanner ? (
        <div
          role="alert"
          className="mb-4 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800"
        >
          {degradedBanner}
        </div>
      ) : null}

      {errorMessage ? (
        <div
          role="alert"
          className="mb-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
        >
          {errorMessage}
        </div>
      ) : null}

      {successMessage ? (
        <div
          role="status"
          className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700"
        >
          {successMessage}
        </div>
      ) : null}

      <form
        onSubmit={(e) => void handleCreate(e)}
        className="mb-6 grid grid-cols-1 gap-3 rounded-md border border-slate-100 bg-slate-50 p-4 sm:grid-cols-2 lg:grid-cols-4"
      >
        <label className="flex flex-col text-xs text-slate-700">
          Deal ID
          <input
            type="text"
            value={dealId}
            onChange={(e) => setDealId(e.target.value)}
            placeholder="deal-2026-042"
            required
            className="mt-1 rounded border border-slate-300 bg-white px-2 py-1.5 text-xs"
          />
        </label>

        <label className="flex flex-col text-xs text-slate-700">
          Stakeholders
          <input
            type="number"
            min={1}
            max={100}
            value={stakeholderCount}
            onChange={(e) => setStakeholderCount(Number(e.target.value))}
            className="mt-1 rounded border border-slate-300 bg-white px-2 py-1.5 text-xs"
          />
        </label>

        <label className="flex flex-col text-xs text-slate-700">
          Document Views
          <input
            type="number"
            min={0}
            max={10000}
            value={documentViewsCount}
            onChange={(e) => setDocumentViewsCount(Number(e.target.value))}
            className="mt-1 rounded border border-slate-300 bg-white px-2 py-1.5 text-xs"
          />
        </label>

        <label className="flex flex-col text-xs text-slate-700">
          Avg Response (hrs)
          <input
            type="number"
            min={0}
            max={2000}
            step={0.5}
            value={avgResponseHours}
            onChange={(e) => setAvgResponseHours(Number(e.target.value))}
            className="mt-1 rounded border border-slate-300 bg-white px-2 py-1.5 text-xs"
          />
        </label>

        <label className="flex flex-col text-xs text-slate-700">
          Redline Rounds
          <input
            type="number"
            min={0}
            max={100}
            value={redlineRounds}
            onChange={(e) => setRedlineRounds(Number(e.target.value))}
            className="mt-1 rounded border border-slate-300 bg-white px-2 py-1.5 text-xs"
          />
        </label>

        <label className="flex flex-col text-xs text-slate-700">
          Historical Sample Size
          <input
            type="number"
            min={0}
            max={100000}
            value={historicalSampleSize}
            onChange={(e) => setHistoricalSampleSize(Number(e.target.value))}
            className="mt-1 rounded border border-slate-300 bg-white px-2 py-1.5 text-xs"
          />
        </label>

        <label className="flex items-center gap-2 pt-5 text-xs text-slate-700">
          <input
            type="checkbox"
            checked={executiveSponsorEngaged}
            onChange={(e) => setExecutiveSponsorEngaged(e.target.checked)}
          />
          Executive Sponsor Engaged
        </label>

        <label className="flex items-center gap-2 pt-5 text-xs text-slate-700">
          <input
            type="checkbox"
            checked={legalReviewStarted}
            onChange={(e) => setLegalReviewStarted(e.target.checked)}
          />
          Legal Review Started
        </label>

        <label className="flex flex-col text-xs text-slate-700 sm:col-span-2 lg:col-span-3">
          Notes (optional)
          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Non-PII deal readiness context"
            className="mt-1 rounded border border-slate-300 bg-white px-2 py-1.5 text-xs"
          />
        </label>

        <div className="flex items-end">
          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? "Predicting..." : "Run Prediction"}
          </button>
        </div>
      </form>

      {loading ? (
        <div className="py-8 text-center text-sm text-slate-500">
          Loading deal velocity predictions...
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-md border border-dashed border-slate-200 py-8 text-center text-sm text-slate-500">
          No predictions yet for this team. Run your first prediction above.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-3 py-2 font-medium">Deal ID</th>
                <th className="px-3 py-2 font-medium">Close Prob.</th>
                <th className="px-3 py-2 font-medium">Est. Days</th>
                <th className="px-3 py-2 font-medium">Prior Used</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Version</th>
                <th className="px-3 py-2 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((item) => (
                <tr key={item.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2 font-medium text-slate-900">
                    {item.dealId}
                  </td>
                  <td className="px-3 py-2 text-slate-700">
                    {item.closeProbabilityPct.toFixed(1)}%
                  </td>
                  <td className="px-3 py-2 text-slate-700">
                    {item.estimatedDaysToClose}d
                  </td>
                  <td className="px-3 py-2 text-slate-700">
                    {item.bayesianPriorUsed ? "Yes (n<10)" : "No"}
                  </td>
                  <td className="px-3 py-2">
                    <span
                      className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium ${STATUS_BADGE_CLASSES[item.status]}`}
                    >
                      {item.status}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-slate-500">v{item.version}</td>
                  <td className="px-3 py-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <select
                        aria-label={`Update status for ${item.dealId}`}
                        value={item.status}
                        onChange={(e) =>
                          void handleUpdateStatus(
                            item,
                            e.target.value as DealVelocityStatus,
                          )
                        }
                        className="rounded border border-slate-300 bg-white px-1.5 py-1 text-[11px]"
                      >
                        <option value="ACTIVE">ACTIVE</option>
                        <option value="CLOSED_WON">CLOSED_WON</option>
                        <option value="STALLED">STALLED</option>
                        <option value="DEGRADED">DEGRADED</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => void handleDelete(item)}
                        className="rounded border border-red-200 px-2 py-1 text-[11px] text-red-700 hover:bg-red-50"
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
