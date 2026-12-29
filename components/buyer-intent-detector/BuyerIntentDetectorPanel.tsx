"use client";

import { useCallback, useEffect, useState } from "react";
import type {
  BuyerIntentSignalDTO,
  BuyerIntentStatus,
} from "@/lib/buyer-intent-detector/types";

const API_ENDPOINT = "/api/v2/docusend_papermaker/buyer-intent-detector";

const STATUS_OPTIONS: BuyerIntentStatus[] = [
  "HIGH_CONVICTION",
  "SKIMMING",
  "BOT_FILTERED",
  "DEGRADED",
];

type PanelViewState = "loading" | "empty" | "error" | "degraded" | "ready";

function statusBadgeClass(status: BuyerIntentStatus): string {
  switch (status) {
    case "HIGH_CONVICTION":
      return "bg-emerald-100 text-emerald-800 border-emerald-300";
    case "SKIMMING":
      return "bg-amber-100 text-amber-800 border-amber-300";
    case "BOT_FILTERED":
      return "bg-slate-200 text-slate-800 border-slate-300";
    case "DEGRADED":
      return "bg-rose-100 text-rose-800 border-rose-300";
  }
}

export function BuyerIntentDetectorPanel({ teamId }: { teamId: string }) {
  const [signals, setSignals] = useState<BuyerIntentSignalDTO[]>([]);
  const [viewState, setViewState] = useState<PanelViewState>("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [viewerSessionId, setViewerSessionId] = useState("");
  const [rawDwellMs, setRawDwellMs] = useState("45000");
  const [pageWordCount, setPageWordCount] = useState("180");
  const [scrollDepthPct, setScrollDepthPct] = useState("90");
  const [isHeadless, setIsHeadless] = useState(false);

  const fetchSignals = useCallback(async () => {
    setViewState("loading");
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
      if (response.status === 503) {
        setViewState("degraded");
        setErrorMessage("Signal detector is temporarily degraded.");
        return;
      }
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(
          body?.error?.message ?? `Request failed (${response.status}).`,
        );
      }
      const payload = (await response.json()) as {
        data?: BuyerIntentSignalDTO[];
      };
      const items = payload.data ?? [];
      setSignals(items);
      if (items.length === 0) {
        setViewState("empty");
      } else if (items.some((item) => item.status === "DEGRADED")) {
        setViewState("degraded");
      } else {
        setViewState("ready");
      }
    } catch (error) {
      setViewState("error");
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Failed to load buyer intent signals.",
      );
    }
  }, [teamId]);

  useEffect(() => {
    void fetchSignals();
  }, [fetchSignals]);

  async function handleCreateSignal(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const idempotencyKey = `ui-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 10)}`;
      const response = await fetch(API_ENDPOINT, {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          idempotencyKey,
          viewerSessionId: viewerSessionId.trim() || `sess-${Date.now()}`,
          rawDwellMs: Number(rawDwellMs),
          pageWordCount: Number(pageWordCount),
          scrollDepthPct: Number(scrollDepthPct),
          isHeadless,
        }),
      });
      const body = await response.json().catch(() => null);
      if (response.status === 503) {
        setViewState("degraded");
        setErrorMessage(
          body?.error?.message ?? "Service temporarily degraded.",
        );
        return;
      }
      if (!response.ok) {
        throw new Error(
          body?.error?.message ?? `Create failed (${response.status}).`,
        );
      }
      setSuccessMessage("Buyer intent signal recorded.");
      setViewerSessionId("");
      await fetchSignals();
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Failed to record buyer intent signal.",
      );
      setViewState("error");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleUpdateStatus(
    signal: BuyerIntentSignalDTO,
    nextStatus: BuyerIntentStatus,
  ) {
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(API_ENDPOINT, {
        method: "PATCH",
        credentials: "include",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          id: signal.id,
          expectedVersion: signal.version,
          status: nextStatus,
        }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(
          body?.error?.message ?? `Update failed (${response.status}).`,
        );
      }
      setSuccessMessage(`Signal status updated to ${nextStatus}.`);
      await fetchSignals();
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Failed to update signal status.",
      );
    }
  }

  async function handleDeleteSignal(signalId: string) {
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(
        `${API_ENDPOINT}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(signalId)}`,
        {
          method: "DELETE",
          credentials: "include",
          cache: "no-store",
        },
      );
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(
          body?.error?.message ?? `Delete failed (${response.status}).`,
        );
      }
      setSuccessMessage("Signal deleted.");
      await fetchSignals();
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Failed to delete signal.",
      );
    }
  }

  return (
    <section
      className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm"
      aria-label="Buyer Intent and Drop-Off Anomaly Detector"
    >
      <header className="mb-4 flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Buyer Intent &amp; Drop-Off Anomaly Detector
          </h2>
          <p className="text-sm text-slate-500">
            Word-density normalized dwell scoring with headless bot filtering
            (R35-F43).
          </p>
        </div>
        <button
          type="button"
          onClick={() => void fetchSignals()}
          className="rounded border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          Refresh
        </button>
      </header>

      {errorMessage ? (
        <div
          role="alert"
          className="mb-4 rounded border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800"
        >
          {errorMessage}
        </div>
      ) : null}

      {viewState === "degraded" ? (
        <div className="mb-4 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Degraded mode active: one or more signals or dependencies require
          attention.
        </div>
      ) : null}

      {successMessage ? (
        <div className="mb-4 rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {successMessage}
        </div>
      ) : null}

      <form
        onSubmit={(event) => void handleCreateSignal(event)}
        className="mb-6 grid grid-cols-1 gap-3 rounded border border-slate-100 bg-slate-50 p-4 md:grid-cols-5"
      >
        <input
          type="text"
          value={viewerSessionId}
          onChange={(e) => setViewerSessionId(e.target.value)}
          placeholder="Viewer session ID"
          className="rounded border border-slate-300 px-3 py-1.5 text-sm"
        />
        <input
          type="number"
          min={0}
          value={rawDwellMs}
          onChange={(e) => setRawDwellMs(e.target.value)}
          placeholder="Raw dwell (ms)"
          className="rounded border border-slate-300 px-3 py-1.5 text-sm"
          required
        />
        <input
          type="number"
          min={1}
          value={pageWordCount}
          onChange={(e) => setPageWordCount(e.target.value)}
          placeholder="Word count"
          className="rounded border border-slate-300 px-3 py-1.5 text-sm"
          required
        />
        <input
          type="number"
          min={0}
          max={100}
          value={scrollDepthPct}
          onChange={(e) => setScrollDepthPct(e.target.value)}
          placeholder="Scroll %"
          className="rounded border border-slate-300 px-3 py-1.5 text-sm"
        />
        <div className="flex items-center justify-between gap-2">
          <label className="flex items-center gap-1.5 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={isHeadless}
              onChange={(e) => setIsHeadless(e.target.checked)}
            />
            Headless
          </label>
          <button
            type="submit"
            disabled={submitting}
            className="rounded bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? "Saving..." : "Record"}
          </button>
        </div>
      </form>

      {viewState === "loading" ? (
        <p className="text-sm text-slate-500">
          Loading buyer intent signals...
        </p>
      ) : viewState === "empty" ? (
        <p className="text-sm text-slate-500">
          No buyer intent signals recorded for this team yet.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-slate-600">
                <th className="py-2 pr-3">Session</th>
                <th className="py-2 pr-3">Score</th>
                <th className="py-2 pr-3">Normalized Dwell</th>
                <th className="py-2 pr-3">Bot Filtered</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 pr-3">Version</th>
                <th className="py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {signals.map((signal) => (
                <tr key={signal.id} className="border-b border-slate-100">
                  <td className="py-2 pr-3 font-mono text-xs">
                    {signal.viewerSessionId}
                  </td>
                  <td className="py-2 pr-3">{signal.intentScore.toFixed(2)}</td>
                  <td className="py-2 pr-3">
                    {signal.normalizedDwellMs.toLocaleString()} ms
                  </td>
                  <td className="py-2 pr-3">
                    {signal.botFiltered ? "Yes" : "No"}
                  </td>
                  <td className="py-2 pr-3">
                    <span
                      className={`inline-block rounded border px-2 py-0.5 text-xs font-medium ${statusBadgeClass(signal.status)}`}
                    >
                      {signal.status}
                    </span>
                  </td>
                  <td className="py-2 pr-3">v{signal.version}</td>
                  <td className="py-2 text-right">
                    <div className="flex items-center justify-end gap-2">
                      <select
                        aria-label={`Update status for ${signal.viewerSessionId}`}
                        value={signal.status}
                        onChange={(e) =>
                          void handleUpdateStatus(
                            signal,
                            e.target.value as BuyerIntentStatus,
                          )
                        }
                        className="rounded border border-slate-300 px-2 py-1 text-xs"
                      >
                        {STATUS_OPTIONS.map((option) => (
                          <option key={option} value={option}>
                            {option}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => void handleDeleteSignal(signal.id)}
                        className="rounded border border-rose-200 px-2 py-1 text-xs text-rose-700 hover:bg-rose-50"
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
