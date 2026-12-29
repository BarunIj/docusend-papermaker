"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";

import {
  INTERACTIVE_TEMPLATE_PRESETS,
  ONBOARDING_SOURCE_SYSTEMS,
  type OnboardingProgressListResult,
  type OnboardingProgressRecord,
  type OnboardingSourceSystem,
} from "@/lib/onboarding-templates/types";

const API_ENDPOINT = "/api/v2/docusend_papermaker/onboarding-templates";

type PanelStatus = "loading" | "empty" | "error" | "degraded" | "success";

interface ApiErrorPayload {
  error?: {
    code?: string;
    message?: string;
  };
}

export interface OnboardingTemplatesPanelProps {
  teamId: string;
}

function statusBadgeClasses(
  status: OnboardingProgressRecord["status"],
): string {
  switch (status) {
    case "COMPLETED":
      return "bg-emerald-100 text-emerald-800 border-emerald-200";
    case "IMPORTING":
      return "bg-blue-100 text-blue-800 border-blue-200";
    case "DEGRADED":
      return "bg-amber-100 text-amber-900 border-amber-300";
    case "DRAFT":
    default:
      return "bg-slate-100 text-slate-700 border-slate-200";
  }
}

export function OnboardingTemplatesPanel({
  teamId,
}: OnboardingTemplatesPanelProps) {
  const [items, setItems] = useState<OnboardingProgressRecord[]>([]);
  const [panelState, setPanelState] = useState<PanelStatus>("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [degradedWarning, setDegradedWarning] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [busyRecordId, setBusyRecordId] = useState<string | null>(null);

  const [selectedTemplateSlug, setSelectedTemplateSlug] = useState<string>(
    INTERACTIVE_TEMPLATE_PRESETS[0]?.slug ?? "fundraising-data-room",
  );
  const [sourceSystem, setSourceSystem] = useState<OnboardingSourceSystem>(
    INTERACTIVE_TEMPLATE_PRESETS[0]?.recommendedSource ?? "csv",
  );
  const [initialImportedItems, setInitialImportedItems] = useState<number>(0);

  const selectedPreset = useMemo(
    () =>
      INTERACTIVE_TEMPLATE_PRESETS.find(
        (preset) => preset.slug === selectedTemplateSlug,
      ) ?? INTERACTIVE_TEMPLATE_PRESETS[0],
    [selectedTemplateSlug],
  );

  const fetchProgress = useCallback(async () => {
    if (!teamId.trim()) {
      setPanelState("error");
      setErrorMessage(
        "A valid teamId is required to load onboarding templates.",
      );
      return;
    }

    setPanelState("loading");
    setErrorMessage(null);
    setDegradedWarning(null);

    try {
      const response = await fetch(
        `${API_ENDPOINT}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          credentials: "include",
          cache: "no-store",
          headers: {
            Accept: "application/json",
          },
        },
      );

      if (!response.ok) {
        const errBody = (await response
          .json()
          .catch(() => ({}))) as ApiErrorPayload;
        throw new Error(
          errBody.error?.message ??
            `Failed to load onboarding templates (HTTP ${response.status}).`,
        );
      }

      const data = (await response.json()) as OnboardingProgressListResult;
      const nextItems = Array.isArray(data.items) ? data.items : [];
      setItems(nextItems);

      if (data.degraded) {
        setDegradedWarning(
          data.warning ??
            "Importer is running in degraded mode. Some items may require recovery.",
        );
        setPanelState("degraded");
      } else if (nextItems.length === 0) {
        setPanelState("empty");
      } else {
        setPanelState("success");
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Unable to load onboarding data.",
      );
      setPanelState("error");
    }
  }, [teamId]);

  useEffect(() => {
    void fetchProgress();
  }, [fetchProgress]);

  const handleTemplateChange = (slug: string) => {
    setSelectedTemplateSlug(slug);
    const preset = INTERACTIVE_TEMPLATE_PRESETS.find((p) => p.slug === slug);
    if (preset) {
      setSourceSystem(preset.recommendedSource);
    }
  };

  const handleCreate = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;

    setSubmitting(true);
    setErrorMessage(null);

    try {
      const idempotencyKey = `onb-${selectedTemplateSlug}-${Date.now()}`;
      const response = await fetch(API_ENDPOINT, {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          teamId,
          idempotencyKey,
          templateSlug: selectedTemplateSlug,
          sourceSystem,
          currentStep: 1,
          totalSteps: selectedPreset?.defaultSteps ?? 4,
          importedItems: Math.max(0, Math.floor(initialImportedItems)),
          status: "DRAFT",
          payloadJson: {
            templateName: selectedPreset?.name ?? selectedTemplateSlug,
            initiatedFrom: "interactive_panel",
          },
        }),
      });

      if (!response.ok) {
        const errBody = (await response
          .json()
          .catch(() => ({}))) as ApiErrorPayload;
        throw new Error(
          errBody.error?.message ??
            `Failed to create onboarding import (HTTP ${response.status}).`,
        );
      }

      setInitialImportedItems(0);
      await fetchProgress();
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Failed to start onboarding template import.",
      );
      setPanelState("error");
    } finally {
      setSubmitting(false);
    }
  };

  const handleAdvanceStep = async (record: OnboardingProgressRecord) => {
    if (busyRecordId) return;
    setBusyRecordId(record.id);
    setErrorMessage(null);

    try {
      const action = record.status === "DEGRADED" ? "recover" : "advance";
      const response = await fetch(API_ENDPOINT, {
        method: "PATCH",
        credentials: "include",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          id: record.id,
          teamId,
          expectedVersion: record.version,
          action,
          importedItems:
            action === "advance"
              ? record.importedItems + 5
              : record.importedItems,
        }),
      });

      if (!response.ok) {
        const errBody = (await response
          .json()
          .catch(() => ({}))) as ApiErrorPayload;
        throw new Error(
          errBody.error?.message ??
            `Failed to update onboarding step (HTTP ${response.status}).`,
        );
      }

      await fetchProgress();
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Unable to update onboarding step.",
      );
      setPanelState("error");
    } finally {
      setBusyRecordId(null);
    }
  };

  const handleDelete = async (record: OnboardingProgressRecord) => {
    if (busyRecordId) return;
    setBusyRecordId(record.id);
    setErrorMessage(null);

    try {
      const query = new URLSearchParams({
        teamId,
        id: record.id,
        expectedVersion: String(record.version),
      });
      const response = await fetch(`${API_ENDPOINT}?${query.toString()}`, {
        method: "DELETE",
        credentials: "include",
        cache: "no-store",
        headers: {
          Accept: "application/json",
        },
      });

      if (!response.ok) {
        const errBody = (await response
          .json()
          .catch(() => ({}))) as ApiErrorPayload;
        throw new Error(
          errBody.error?.message ??
            `Failed to delete onboarding progress (HTTP ${response.status}).`,
        );
      }

      await fetchProgress();
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Unable to delete onboarding progress.",
      );
      setPanelState("error");
    } finally {
      setBusyRecordId(null);
    }
  };

  return (
    <section
      aria-label="Zero-Friction Importer and Interactive Templates"
      className="space-y-6 rounded-xl border border-slate-200 bg-white p-6 shadow-sm"
    >
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Zero-Friction Importer &amp; Interactive Templates
          </h2>
          <p className="text-sm text-slate-600">
            Launch guided workspace imports with progressive step verification
            and tamper-evident audit checksums.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void fetchProgress()}
          disabled={panelState === "loading"}
          className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          {panelState === "loading" ? "Refreshing..." : "Refresh"}
        </button>
      </header>

      <form
        onSubmit={(e) => void handleCreate(e)}
        className="grid gap-4 rounded-lg border border-slate-200 bg-slate-50 p-4 md:grid-cols-4"
      >
        <div className="md:col-span-2">
          <label
            htmlFor="onboarding-template-slug"
            className="mb-1 block text-xs font-medium text-slate-700"
          >
            Interactive Template
          </label>
          <select
            id="onboarding-template-slug"
            value={selectedTemplateSlug}
            onChange={(e) => handleTemplateChange(e.target.value)}
            className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
          >
            {INTERACTIVE_TEMPLATE_PRESETS.map((preset) => (
              <option key={preset.slug} value={preset.slug}>
                {preset.name} ({preset.defaultSteps} steps)
              </option>
            ))}
          </select>
          {selectedPreset ? (
            <p className="mt-1 text-xs text-slate-500">
              {selectedPreset.description}
            </p>
          ) : null}
        </div>

        <div>
          <label
            htmlFor="onboarding-source-system"
            className="mb-1 block text-xs font-medium text-slate-700"
          >
            Source System
          </label>
          <select
            id="onboarding-source-system"
            value={sourceSystem}
            onChange={(e) =>
              setSourceSystem(e.target.value as OnboardingSourceSystem)
            }
            className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
          >
            {ONBOARDING_SOURCE_SYSTEMS.map((source) => (
              <option key={source} value={source}>
                {source}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-col justify-between gap-2">
          <div>
            <label
              htmlFor="onboarding-initial-items"
              className="mb-1 block text-xs font-medium text-slate-700"
            >
              Initial Items
            </label>
            <input
              id="onboarding-initial-items"
              type="number"
              min={0}
              max={1000000}
              value={initialImportedItems}
              onChange={(e) =>
                setInitialImportedItems(Number(e.target.value) || 0)
              }
              className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
            />
          </div>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? "Starting..." : "Start Import"}
          </button>
        </div>
      </form>

      {panelState === "degraded" && degradedWarning ? (
        <div
          role="status"
          className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          <strong className="font-semibold">Degraded mode:</strong>{" "}
          {degradedWarning}
        </div>
      ) : null}

      {panelState === "error" && errorMessage ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={() => void fetchProgress()}
            className="rounded-md border border-red-300 bg-white px-3 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
          >
            Retry
          </button>
        </div>
      ) : null}

      {panelState === "loading" ? (
        <div
          role="status"
          className="space-y-3 rounded-lg border border-slate-200 p-4"
        >
          <div className="h-4 w-1/3 animate-pulse rounded bg-slate-200" />
          <div className="h-3 w-full animate-pulse rounded bg-slate-100" />
          <div className="h-3 w-2/3 animate-pulse rounded bg-slate-100" />
        </div>
      ) : null}

      {panelState === "empty" ? (
        <div className="rounded-lg border border-dashed border-slate-300 p-8 text-center">
          <p className="text-sm font-medium text-slate-800">
            No onboarding imports yet
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Choose an interactive template above and start your first
            zero-friction import.
          </p>
        </div>
      ) : null}

      {(panelState === "success" || panelState === "degraded") &&
      items.length > 0 ? (
        <ul className="space-y-3">
          {items.map((item) => {
            const pct = Math.min(
              100,
              Math.round(
                (item.currentStep / Math.max(1, item.totalSteps)) * 100,
              ),
            );
            const isBusy = busyRecordId === item.id;
            const isCompleted = item.status === "COMPLETED";

            return (
              <li
                key={item.id}
                className="rounded-lg border border-slate-200 p-4 transition-colors hover:border-slate-300"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-slate-900">
                        {item.templateSlug}
                      </span>
                      <span
                        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${statusBadgeClasses(
                          item.status,
                        )}`}
                      >
                        {item.status}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600">
                      Source:{" "}
                      <span className="font-medium">{item.sourceSystem}</span>{" "}
                      &middot; Step {item.currentStep} of {item.totalSteps}{" "}
                      &middot; {item.importedItems} imported items &middot; v
                      {item.version}
                    </p>
                    <p className="font-mono text-[11px] text-slate-400">
                      Checksum: {item.auditChecksum.slice(0, 16)}...
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    {!isCompleted ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleAdvanceStep(item)}
                        className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                      >
                        {isBusy
                          ? "Updating..."
                          : item.status === "DEGRADED"
                            ? "Recover"
                            : "Advance Step"}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleDelete(item)}
                      className="rounded-md border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                    >
                      Delete
                    </button>
                  </div>
                </div>

                <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full rounded-full bg-blue-600 transition-all"
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}

export default OnboardingTemplatesPanel;
