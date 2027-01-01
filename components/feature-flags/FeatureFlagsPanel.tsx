"use client";

import React, { useCallback, useEffect, useState } from "react";

import type {
  ExperimentAssignmentRecord,
  ExperimentAssignmentStatus,
} from "@/lib/feature-flags/types";

interface FeatureFlagsListResponse {
  featureId: string;
  teamId: string;
  items: ExperimentAssignmentRecord[];
  degraded: boolean;
  circuitOpen: boolean;
  error?: {
    code: string;
    message: string;
  };
}

interface MutationErrorResponse {
  error?: {
    code?: string;
    message?: string;
  };
}

const API_ENDPOINT = "/api/v2/docusend_papermaker/feature-flags";

const STATUS_OPTIONS: ExperimentAssignmentStatus[] = [
  "ACTIVE",
  "PAUSED",
  "ROLLED_OUT",
  "DEGRADED",
];

function createClientIdempotencyKey(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `ff-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function FeatureFlagsPanel({ teamId }: { teamId: string }) {
  const [items, setItems] = useState<ExperimentAssignmentRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [degraded, setDegraded] = useState<boolean>(false);

  const [flagKey, setFlagKey] = useState<string>("");
  const [subjectKey, setSubjectKey] = useState<string>("");
  const [rolloutPct, setRolloutPct] = useState<number>(50);
  const [treatmentVariant, setTreatmentVariant] = useState<string>("treatment");
  const [controlVariant, setControlVariant] = useState<string>("control");

  const [draftRollouts, setDraftRollouts] = useState<Record<string, number>>(
    {},
  );
  const [draftStatuses, setDraftStatuses] = useState<
    Record<string, ExperimentAssignmentStatus>
  >({});

  const loadAssignments = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const response = await fetch(
        `${API_ENDPOINT}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          credentials: "include",
          cache: "no-store",
        },
      );
      const data = (await response.json()) as FeatureFlagsListResponse;
      if (!response.ok) {
        setErrorMessage(
          data.error?.message ??
            `Failed to load feature flags (HTTP ${response.status}).`,
        );
        setDegraded(false);
        return;
      }

      const loadedItems = Array.isArray(data.items) ? data.items : [];
      setItems(loadedItems);
      setDegraded(Boolean(data.degraded || data.circuitOpen));

      const nextRollouts: Record<string, number> = {};
      const nextStatuses: Record<string, ExperimentAssignmentStatus> = {};
      for (const item of loadedItems) {
        nextRollouts[item.id] = item.rolloutPct;
        nextStatuses[item.id] = item.status;
      }
      setDraftRollouts(nextRollouts);
      setDraftStatuses(nextStatuses);
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Network error while loading feature flags.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadAssignments();
  }, [loadAssignments]);

  async function handleCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const response = await fetch(API_ENDPOINT, {
        method: "POST",
        credentials: "include",
        headers: {
          "content-type": "application/json",
          "idempotency-key": createClientIdempotencyKey(),
        },
        body: JSON.stringify({
          teamId,
          flagKey: flagKey.trim(),
          subjectKey: subjectKey.trim(),
          rolloutPct,
          treatmentVariant: treatmentVariant.trim() || "treatment",
          controlVariant: controlVariant.trim() || "control",
        }),
      });

      const payload = (await response.json()) as MutationErrorResponse & {
        assignment?: ExperimentAssignmentRecord;
        replayed?: boolean;
      };

      if (!response.ok) {
        setErrorMessage(
          payload.error?.message ??
            `Failed to create assignment (HTTP ${response.status}).`,
        );
        return;
      }

      setFlagKey("");
      setSubjectKey("");
      setRolloutPct(50);
      setSuccessMessage(
        payload.assignment
          ? `Assigned "${payload.assignment.flagKey}" -> ${payload.assignment.variant} (bucket ${payload.assignment.bucketScore}).`
          : "Feature flag assignment created.",
      );
      await loadAssignments();
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Network error while creating assignment.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleUpdateRollout(item: ExperimentAssignmentRecord) {
    setSubmitting(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    const nextRollout = draftRollouts[item.id] ?? item.rolloutPct;
    const nextStatus = draftStatuses[item.id] ?? item.status;

    try {
      const response = await fetch(API_ENDPOINT, {
        method: "PATCH",
        credentials: "include",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          teamId,
          id: item.id,
          expectedVersion: item.version,
          rolloutPct: nextRollout,
          status: nextStatus,
        }),
      });

      const payload = (await response.json()) as MutationErrorResponse & {
        assignment?: ExperimentAssignmentRecord;
      };

      if (!response.ok) {
        setErrorMessage(
          payload.error?.message ??
            `Failed to update rollout (HTTP ${response.status}).`,
        );
        return;
      }

      setSuccessMessage(
        payload.assignment
          ? `Updated "${payload.assignment.flagKey}" to ${payload.assignment.rolloutPct}% (${payload.assignment.status}, v${payload.assignment.version}).`
          : "Rollout updated.",
      );
      await loadAssignments();
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Network error while updating rollout.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDelete(item: ExperimentAssignmentRecord) {
    setSubmitting(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const response = await fetch(
        `${API_ENDPOINT}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(item.id)}`,
        {
          method: "DELETE",
          credentials: "include",
        },
      );

      const payload = (await response.json()) as MutationErrorResponse;
      if (!response.ok) {
        setErrorMessage(
          payload.error?.message ??
            `Failed to delete assignment (HTTP ${response.status}).`,
        );
        return;
      }

      setSuccessMessage(
        `Deleted assignment for "${item.flagKey}" (${item.subjectKey}).`,
      );
      await loadAssignments();
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Network error while deleting assignment.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="space-y-6 rounded-lg border border-gray-200 bg-white p-6 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">
            Feature Flags &amp; Controlled Rollout SDK
          </h2>
          <p className="text-sm text-gray-600">
            Deterministic SHA-256 sticky bucketing and HMAC-verified rollout
            assignments for team{" "}
            <span className="font-mono text-gray-800">{teamId}</span>.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAssignments()}
          disabled={loading || submitting}
          className="rounded-md border border-gray-300 px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
        >
          Refresh
        </button>
      </div>

      {degraded ? (
        <div
          role="status"
          className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
        >
          Degraded mode active: the feature-flag storage circuit breaker is
          temporarily open. Assignments will resume automatically once storage
          recovers.
        </div>
      ) : null}

      {errorMessage ? (
        <div
          role="alert"
          className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800"
        >
          {errorMessage}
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

      <form
        onSubmit={(event) => void handleCreate(event)}
        className="grid grid-cols-1 gap-3 rounded-md border border-gray-100 bg-gray-50 p-4 md:grid-cols-6"
      >
        <div className="md:col-span-2">
          <label
            htmlFor="ff-flag-key"
            className="block text-xs font-medium text-gray-700"
          >
            Flag Key
          </label>
          <input
            id="ff-flag-key"
            type="text"
            required
            value={flagKey}
            onChange={(e) => setFlagKey(e.target.value)}
            placeholder="checkout_v2_rollout"
            className="mt-1 w-full rounded-md border border-gray-300 px-2.5 py-1.5 text-sm"
          />
        </div>
        <div className="md:col-span-2">
          <label
            htmlFor="ff-subject-key"
            className="block text-xs font-medium text-gray-700"
          >
            Subject Key
          </label>
          <input
            id="ff-subject-key"
            type="text"
            required
            value={subjectKey}
            onChange={(e) => setSubjectKey(e.target.value)}
            placeholder="org_12345"
            className="mt-1 w-full rounded-md border border-gray-300 px-2.5 py-1.5 text-sm"
          />
        </div>
        <div>
          <label
            htmlFor="ff-rollout-pct"
            className="block text-xs font-medium text-gray-700"
          >
            Rollout (%)
          </label>
          <input
            id="ff-rollout-pct"
            type="number"
            min={0}
            max={100}
            required
            value={rolloutPct}
            onChange={(e) => setRolloutPct(Number(e.target.value))}
            className="mt-1 w-full rounded-md border border-gray-300 px-2.5 py-1.5 text-sm"
          />
        </div>
        <div className="flex items-end">
          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-md bg-gray-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-gray-800 disabled:opacity-50"
          >
            {submitting ? "Saving..." : "Assign Flag"}
          </button>
        </div>
        <div className="md:col-span-3">
          <label
            htmlFor="ff-treatment"
            className="block text-xs font-medium text-gray-700"
          >
            Treatment Variant
          </label>
          <input
            id="ff-treatment"
            type="text"
            value={treatmentVariant}
            onChange={(e) => setTreatmentVariant(e.target.value)}
            className="mt-1 w-full rounded-md border border-gray-300 px-2.5 py-1.5 text-sm"
          />
        </div>
        <div className="md:col-span-3">
          <label
            htmlFor="ff-control"
            className="block text-xs font-medium text-gray-700"
          >
            Control Variant
          </label>
          <input
            id="ff-control"
            type="text"
            value={controlVariant}
            onChange={(e) => setControlVariant(e.target.value)}
            className="mt-1 w-full rounded-md border border-gray-300 px-2.5 py-1.5 text-sm"
          />
        </div>
      </form>

      {loading ? (
        <div className="py-8 text-center text-sm text-gray-500">
          Loading feature flag assignments...
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-md border border-dashed border-gray-300 py-8 text-center text-sm text-gray-500">
          No feature flag assignments yet. Create one above to start a
          controlled rollout.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200 text-sm">
            <thead className="bg-gray-50 text-left text-xs font-medium uppercase text-gray-500">
              <tr>
                <th className="px-3 py-2">Flag</th>
                <th className="px-3 py-2">Subject</th>
                <th className="px-3 py-2">Variant</th>
                <th className="px-3 py-2">Bucket</th>
                <th className="px-3 py-2">Rollout %</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Version</th>
                <th className="px-3 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {items.map((item) => (
                <tr key={item.id}>
                  <td className="px-3 py-2 font-mono text-xs text-gray-900">
                    {item.flagKey}
                  </td>
                  <td className="px-3 py-2 font-mono text-xs text-gray-700">
                    {item.subjectKey}
                  </td>
                  <td className="px-3 py-2 font-medium text-gray-900">
                    {item.variant}
                  </td>
                  <td className="px-3 py-2 text-gray-600">
                    {item.bucketScore}/99
                  </td>
                  <td className="px-3 py-2">
                    <input
                      type="number"
                      min={0}
                      max={100}
                      aria-label={`Rollout percentage for ${item.flagKey}`}
                      value={draftRollouts[item.id] ?? item.rolloutPct}
                      onChange={(e) =>
                        setDraftRollouts((prev) => ({
                          ...prev,
                          [item.id]: Number(e.target.value),
                        }))
                      }
                      className="w-20 rounded border border-gray-300 px-2 py-1 text-xs"
                    />
                  </td>
                  <td className="px-3 py-2">
                    <select
                      aria-label={`Status for ${item.flagKey}`}
                      value={draftStatuses[item.id] ?? item.status}
                      onChange={(e) =>
                        setDraftStatuses((prev) => ({
                          ...prev,
                          [item.id]: e.target
                            .value as ExperimentAssignmentStatus,
                        }))
                      }
                      className="rounded border border-gray-300 px-2 py-1 text-xs"
                    >
                      {STATUS_OPTIONS.map((statusOption) => (
                        <option key={statusOption} value={statusOption}>
                          {statusOption}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-3 py-2 text-xs text-gray-600">
                    v{item.version}
                  </td>
                  <td className="space-x-2 px-3 py-2 text-right">
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleUpdateRollout(item)}
                      className="rounded border border-gray-300 px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                    >
                      Update
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleDelete(item)}
                      className="rounded border border-red-300 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                    >
                      Delete
                    </button>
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

export default FeatureFlagsPanel;
