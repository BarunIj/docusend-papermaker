"use client";

import React, { useCallback, useEffect, useState } from "react";

import type {
  BillingEntitlementRecord,
  BillingEntitlementStatus,
  UsageAggregationSummary,
} from "@/lib/billing-entitlements/types";

interface BillingEntitlementsApiResponse {
  items?: BillingEntitlementRecord[];
  total?: number;
  aggregates?: UsageAggregationSummary[];
  degraded?: boolean;
  error?: {
    code?: string;
    message?: string;
  };
}

type PanelState = "loading" | "empty" | "error" | "degraded" | "success";

const API_BASE = "/api/v2/docusend_papermaker/billing-entitlements";

const STATUS_OPTIONS: BillingEntitlementStatus[] = [
  "ACTIVE",
  "PAST_DUE",
  "SUSPENDED",
  "DEGRADED",
];

function defaultPeriodRange(): { start: string; end: string } {
  const now = new Date();
  const start = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0),
  );
  const end = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0),
  );
  return {
    start: start.toISOString().slice(0, 16),
    end: end.toISOString().slice(0, 16),
  };
}

export function BillingEntitlementsPanel({ teamId }: { teamId: string }) {
  const [panelState, setPanelState] = useState<PanelState>("loading");
  const [items, setItems] = useState<BillingEntitlementRecord[]>([]);
  const [aggregates, setAggregates] = useState<UsageAggregationSummary[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const initialPeriod = defaultPeriodRange();
  const [planTier, setPlanTier] = useState("pro");
  const [meterKey, setMeterKey] = useState("documents.published");
  const [quotaLimit, setQuotaLimit] = useState("1000");
  const [periodStart, setPeriodStart] = useState(initialPeriod.start);
  const [periodEnd, setPeriodEnd] = useState(initialPeriod.end);
  const [incrementById, setIncrementById] = useState<Record<string, string>>(
    {},
  );

  const loadEntitlements = useCallback(async () => {
    setPanelState("loading");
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
      const data = (await response.json()) as BillingEntitlementsApiResponse;

      if (response.status === 503 || data.degraded) {
        setPanelState("degraded");
        setErrorMessage(
          data.error?.message ??
            "Billing metering is temporarily degraded. Please retry shortly.",
        );
        return;
      }

      if (!response.ok) {
        setPanelState("error");
        setErrorMessage(
          data.error?.message ??
            `Failed to load billing entitlements (HTTP ${response.status}).`,
        );
        return;
      }

      const nextItems = data.items ?? [];
      setItems(nextItems);
      setAggregates(data.aggregates ?? []);
      setPanelState(nextItems.length === 0 ? "empty" : "success");
    } catch (err) {
      setPanelState("error");
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Network error while loading billing entitlements.",
      );
    }
  }, [teamId]);

  useEffect(() => {
    void loadEntitlements();
  }, [loadEntitlements]);

  const handleCreate = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitting(true);
    setErrorMessage(null);
    try {
      const parsedQuota = Number.parseInt(quotaLimit, 10);
      const idempotencyKey = `ent-${teamId}-${meterKey.trim()}-${Date.now()}`;
      const response = await fetch(API_BASE, {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: {
          "content-type": "application/json",
          "idempotency-key": idempotencyKey,
        },
        body: JSON.stringify({
          teamId,
          idempotencyKey,
          planTier: planTier.trim() || "pro",
          meterKey: meterKey.trim(),
          quotaLimit: Number.isNaN(parsedQuota) ? 1000 : parsedQuota,
          usedUnits: 0,
          periodStart: new Date(periodStart).toISOString(),
          periodEnd: new Date(periodEnd).toISOString(),
          status: "ACTIVE",
          payloadJson: { source: "self_serve_panel" },
        }),
      });
      const data = (await response.json()) as BillingEntitlementsApiResponse;
      if (response.status === 503 || data.degraded) {
        setPanelState("degraded");
        setErrorMessage(
          data.error?.message ?? "Billing service is temporarily degraded.",
        );
        return;
      }
      if (!response.ok) {
        setErrorMessage(
          data.error?.message ??
            `Unable to create entitlement (HTTP ${response.status}).`,
        );
        return;
      }
      await loadEntitlements();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to create entitlement.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleIncrementUsage = async (record: BillingEntitlementRecord) => {
    const rawDelta = incrementById[record.id] ?? "10";
    const incrementUnits = Number.parseInt(rawDelta, 10);
    if (Number.isNaN(incrementUnits) || incrementUnits < 0) {
      setErrorMessage("Usage increment must be a non-negative integer.");
      return;
    }

    setBusyId(record.id);
    setErrorMessage(null);
    try {
      const response = await fetch(API_BASE, {
        method: "PATCH",
        credentials: "include",
        cache: "no-store",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          id: record.id,
          teamId,
          expectedVersion: record.version,
          incrementUnits,
        }),
      });
      const data = (await response.json()) as BillingEntitlementsApiResponse;
      if (response.status === 503 || data.degraded) {
        setPanelState("degraded");
        setErrorMessage(
          data.error?.message ?? "Billing service is temporarily degraded.",
        );
        return;
      }
      if (!response.ok) {
        setErrorMessage(
          data.error?.message ??
            `Unable to update usage (HTTP ${response.status}).`,
        );
        return;
      }
      await loadEntitlements();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to update usage.",
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleStatusChange = async (
    record: BillingEntitlementRecord,
    nextStatus: BillingEntitlementStatus,
  ) => {
    setBusyId(record.id);
    setErrorMessage(null);
    try {
      const response = await fetch(API_BASE, {
        method: "PATCH",
        credentials: "include",
        cache: "no-store",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          id: record.id,
          teamId,
          expectedVersion: record.version,
          status: nextStatus,
        }),
      });
      const data = (await response.json()) as BillingEntitlementsApiResponse;
      if (response.status === 503 || data.degraded) {
        setPanelState("degraded");
        setErrorMessage(
          data.error?.message ?? "Billing service is temporarily degraded.",
        );
        return;
      }
      if (!response.ok) {
        setErrorMessage(
          data.error?.message ??
            `Unable to update status (HTTP ${response.status}).`,
        );
        return;
      }
      await loadEntitlements();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to update status.",
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (record: BillingEntitlementRecord) => {
    setBusyId(record.id);
    setErrorMessage(null);
    try {
      const query = new URLSearchParams({
        teamId,
        id: record.id,
        expectedVersion: String(record.version),
      });
      const response = await fetch(`${API_BASE}?${query.toString()}`, {
        method: "DELETE",
        credentials: "include",
        cache: "no-store",
      });
      const data = (await response.json()) as BillingEntitlementsApiResponse;
      if (response.status === 503 || data.degraded) {
        setPanelState("degraded");
        setErrorMessage(
          data.error?.message ?? "Billing service is temporarily degraded.",
        );
        return;
      }
      if (!response.ok) {
        setErrorMessage(
          data.error?.message ??
            `Unable to delete entitlement (HTTP ${response.status}).`,
        );
        return;
      }
      await loadEntitlements();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to delete entitlement.",
      );
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section
      aria-label="Billing Entitlements and Usage Metering"
      className="space-y-6 rounded-lg border border-gray-200 bg-white p-6 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">
            Usage Metering &amp; Self-Serve Billing
          </h2>
          <p className="text-sm text-gray-500">
            Manage metered quotas, track overages, and update billing
            entitlement statuses for team{" "}
            <span className="font-mono">{teamId}</span>.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadEntitlements()}
          disabled={panelState === "loading"}
          className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
        >
          Refresh
        </button>
      </div>

      {panelState === "degraded" && (
        <div
          role="status"
          className="rounded-md border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900"
        >
          <p className="font-medium">Degraded Mode Active</p>
          <p className="mt-1">
            {errorMessage ??
              "Usage metering is temporarily degraded due to downstream errors."}
          </p>
        </div>
      )}

      {panelState === "error" && (
        <div
          role="alert"
          className="rounded-md border border-red-300 bg-red-50 p-4 text-sm text-red-900"
        >
          <p className="font-medium">Unable to Load Billing Entitlements</p>
          <p className="mt-1">{errorMessage}</p>
        </div>
      )}

      {panelState !== "error" &&
        panelState !== "degraded" &&
        errorMessage !== null && (
          <div
            role="alert"
            className="rounded-md border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800"
          >
            {errorMessage}
          </div>
        )}

      <form
        onSubmit={(event) => void handleCreate(event)}
        className="grid grid-cols-1 gap-3 rounded-md border border-gray-200 bg-gray-50 p-4 md:grid-cols-6"
      >
        <label className="flex flex-col text-xs font-medium text-gray-700">
          Plan Tier
          <select
            value={planTier}
            onChange={(e) => setPlanTier(e.target.value)}
            className="mt-1 rounded border border-gray-300 bg-white px-2 py-1.5 text-sm"
          >
            <option value="free">free</option>
            <option value="starter">starter</option>
            <option value="pro">pro</option>
            <option value="business">business</option>
            <option value="enterprise">enterprise</option>
          </select>
        </label>

        <label className="flex flex-col text-xs font-medium text-gray-700">
          Meter Key
          <input
            type="text"
            required
            value={meterKey}
            onChange={(e) => setMeterKey(e.target.value)}
            placeholder="documents.published"
            className="mt-1 rounded border border-gray-300 bg-white px-2 py-1.5 text-sm"
          />
        </label>

        <label className="flex flex-col text-xs font-medium text-gray-700">
          Quota Limit
          <input
            type="number"
            min={0}
            required
            value={quotaLimit}
            onChange={(e) => setQuotaLimit(e.target.value)}
            className="mt-1 rounded border border-gray-300 bg-white px-2 py-1.5 text-sm"
          />
        </label>

        <label className="flex flex-col text-xs font-medium text-gray-700">
          Period Start
          <input
            type="datetime-local"
            required
            value={periodStart}
            onChange={(e) => setPeriodStart(e.target.value)}
            className="mt-1 rounded border border-gray-300 bg-white px-2 py-1.5 text-sm"
          />
        </label>

        <label className="flex flex-col text-xs font-medium text-gray-700">
          Period End
          <input
            type="datetime-local"
            required
            value={periodEnd}
            onChange={(e) => setPeriodEnd(e.target.value)}
            className="mt-1 rounded border border-gray-300 bg-white px-2 py-1.5 text-sm"
          />
        </label>

        <div className="flex items-end">
          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-md bg-gray-900 px-3 py-2 text-sm font-medium text-white hover:bg-gray-800 disabled:opacity-50"
          >
            {submitting ? "Creating..." : "Add Entitlement"}
          </button>
        </div>
      </form>

      {panelState === "loading" && (
        <div className="py-8 text-center text-sm text-gray-500">
          Loading billing entitlements...
        </div>
      )}

      {panelState === "empty" && (
        <div className="rounded-md border border-dashed border-gray-300 p-8 text-center text-sm text-gray-500">
          No billing entitlements configured for this team yet. Create one above
          to start metering usage.
        </div>
      )}

      {panelState === "success" && (
        <>
          {aggregates.length > 0 && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {aggregates.map((agg) => (
                <div
                  key={agg.meterKey}
                  className="rounded-md border border-gray-200 p-4"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-xs font-semibold text-gray-700">
                      {agg.meterKey}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                        agg.isOverQuota
                          ? "bg-red-100 text-red-800"
                          : "bg-emerald-100 text-emerald-800"
                      }`}
                    >
                      {agg.utilizationPct}%
                    </span>
                  </div>
                  <p className="mt-2 text-lg font-semibold text-gray-900">
                    {agg.totalUsedUnits.toLocaleString()} /{" "}
                    {agg.totalQuotaLimit.toLocaleString()}
                  </p>
                  <p className="mt-1 text-xs text-gray-500">
                    Remaining: {agg.remainingUnits.toLocaleString()} &middot;
                    Overage: {agg.overageUnits.toLocaleString()}
                  </p>
                </div>
              ))}
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50 text-left text-xs font-medium uppercase text-gray-500">
                <tr>
                  <th className="px-3 py-2">Meter / Plan</th>
                  <th className="px-3 py-2">Usage</th>
                  <th className="px-3 py-2">Period</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Record Usage</th>
                  <th className="px-3 py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {items.map((record) => {
                  const overage = Math.max(
                    0,
                    record.usedUnits - record.quotaLimit,
                  );
                  const isBusy = busyId === record.id;
                  return (
                    <tr key={record.id}>
                      <td className="px-3 py-2">
                        <div className="font-mono text-xs font-medium text-gray-900">
                          {record.meterKey}
                        </div>
                        <div className="text-xs text-gray-500">
                          {record.planTier} &middot; v{record.version}
                        </div>
                      </td>
                      <td className="px-3 py-2">
                        <div className="font-medium text-gray-900">
                          {record.usedUnits.toLocaleString()} /{" "}
                          {record.quotaLimit.toLocaleString()}
                        </div>
                        {overage > 0 && (
                          <div className="text-xs text-red-600">
                            +{overage.toLocaleString()} overage
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 text-xs text-gray-600">
                        <div>{record.periodStart.slice(0, 10)}</div>
                        <div>to {record.periodEnd.slice(0, 10)}</div>
                      </td>
                      <td className="px-3 py-2">
                        <select
                          aria-label={`Status for ${record.meterKey}`}
                          value={record.status}
                          disabled={isBusy}
                          onChange={(e) =>
                            void handleStatusChange(
                              record,
                              e.target.value as BillingEntitlementStatus,
                            )
                          }
                          className="rounded border border-gray-300 bg-white px-2 py-1 text-xs"
                        >
                          {STATUS_OPTIONS.map((statusOption) => (
                            <option key={statusOption} value={statusOption}>
                              {statusOption}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-2">
                          <input
                            type="number"
                            min={0}
                            aria-label={`Increment units for ${record.meterKey}`}
                            value={incrementById[record.id] ?? "10"}
                            onChange={(e) =>
                              setIncrementById((prev) => ({
                                ...prev,
                                [record.id]: e.target.value,
                              }))
                            }
                            className="w-20 rounded border border-gray-300 px-2 py-1 text-xs"
                          />
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleIncrementUsage(record)}
                            className="rounded bg-blue-600 px-2 py-1 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                          >
                            +Usage
                          </button>
                        </div>
                      </td>
                      <td className="px-3 py-2 text-right">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDelete(record)}
                          className="rounded border border-red-200 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                        >
                          Delete
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
