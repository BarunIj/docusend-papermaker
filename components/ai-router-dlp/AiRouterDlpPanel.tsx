"use client";

import React, { useCallback, useEffect, useState } from "react";

export interface AiRouterDlpPanelProps {
  teamId: string;
  userId?: string;
  authToken?: string;
}

interface DlpFindingView {
  category: string;
  count: number;
  placeholder: string;
}

interface TracePayloadView {
  redactedPrompt?: string;
  dlpFindings?: DlpFindingView[];
  frontierModelIds?: string[];
  excludedCooledDownModels?: string[];
  degradedMode?: boolean;
  notes?: string;
}

interface TraceView {
  id: string;
  teamId: string;
  idempotencyKey: string;
  selectedModel: string;
  paretoScore: number;
  dlpRedactionCount: number;
  promptTokens: number;
  completionTokens: number;
  estimatedCostMicros: number;
  serverLatencyMs: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: TracePayloadView;
  createdByUserId: string;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface LedgerView {
  id: string;
  teamId: string;
  tokenQuota: number;
  tokensConsumed: number;
  costMicrosConsumed: number;
  version: number;
  auditChecksum: string;
  updatedAt: string;
}

const API_ENDPOINT = "/api/v2/docusend_papermaker/ai-router-dlp";

export function AiRouterDlpPanel({
  teamId,
  userId = "ui-operator",
  authToken = "session-active",
}: AiRouterDlpPanelProps) {
  const [traces, setTraces] = useState<TraceView[]>([]);
  const [ledger, setLedger] = useState<LedgerView | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [prompt, setPrompt] = useState<string>("");
  const [degradedMode, setDegradedMode] = useState<boolean>(false);
  const [cooledDownInput, setCooledDownInput] = useState<string>("");
  const [qualityWeight, setQualityWeight] = useState<number>(0.5);
  const [costWeight, setCostWeight] = useState<number>(0.3);
  const [latencyWeight, setLatencyWeight] = useState<number>(0.2);

  const buildHeaders = useCallback((): Record<string, string> => {
    return {
      "Content-Type": "application/json",
      Authorization: `Bearer ${authToken}`,
      "x-user-id": userId,
      "x-team-id": teamId,
      "x-user-role": "ADMIN",
    };
  }, [authToken, teamId, userId]);

  const fetchSnapshot = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `${API_ENDPOINT}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          headers: buildHeaders(),
        },
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(
          data?.error?.message ?? "Failed to load AI router data",
        );
      }
      setTraces(Array.isArray(data.traces) ? data.traces : []);
      setLedger(data.ledger ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load traces");
    } finally {
      setLoading(false);
    }
  }, [buildHeaders, teamId]);

  useEffect(() => {
    void fetchSnapshot();
  }, [fetchSnapshot]);

  const handleRouteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim()) {
      setError("Enter a prompt to route through DLP guardrails.");
      return;
    }
    setSubmitting(true);
    setError(null);
    setStatusMessage(null);

    const cooledDownModels = cooledDownInput
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    try {
      const res = await fetch(API_ENDPOINT, {
        method: "POST",
        headers: buildHeaders(),
        body: JSON.stringify({
          teamId,
          idempotencyKey: `ui-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          prompt,
          degradedMode,
          cooledDownModels,
          weights: {
            quality: qualityWeight,
            cost: costWeight,
            latency: latencyWeight,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(
          data?.error?.message ?? `Routing failed (${res.status})`,
        );
      }
      setPrompt("");
      setStatusMessage(
        `Routed to ${data.trace.selectedModel} (Pareto ${data.trace.paretoScore}, ${data.trace.dlpRedactionCount} DLP redactions, ${data.trace.serverLatencyMs}ms server latency).`,
      );
      await fetchSnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Routing request failed");
    } finally {
      setSubmitting(false);
    }
  };

  const handlePatchStatus = async (trace: TraceView, nextStatus: string) => {
    setError(null);
    setStatusMessage(null);
    try {
      const res = await fetch(API_ENDPOINT, {
        method: "PATCH",
        headers: buildHeaders(),
        body: JSON.stringify({
          teamId,
          id: trace.id,
          expectedVersion: trace.version,
          status: nextStatus,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error?.message ?? "Failed to update trace");
      }
      setStatusMessage(
        `Updated trace ${trace.id} to ${nextStatus} (v${data.trace.version}).`,
      );
      await fetchSnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update trace");
    }
  };

  const handleSoftDelete = async (trace: TraceView) => {
    setError(null);
    setStatusMessage(null);
    try {
      const res = await fetch(
        `${API_ENDPOINT}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(trace.id)}&expectedVersion=${trace.version}`,
        {
          method: "DELETE",
          headers: buildHeaders(),
        },
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error?.message ?? "Failed to archive trace");
      }
      setStatusMessage(
        `Soft-deleted trace ${trace.id}. Immutable budget ledger preserved at ${data.ledger.tokensConsumed}/${data.ledger.tokenQuota} tokens.`,
      );
      await fetchSnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to archive trace");
    }
  };

  const budgetPct =
    ledger && ledger.tokenQuota > 0
      ? Math.min(
          100,
          Math.round((ledger.tokensConsumed / ledger.tokenQuota) * 100),
        )
      : 0;

  return (
    <section className="space-y-6 rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Unified AI Router &amp; DLP Guardrails
          </h2>
          <p className="text-sm text-slate-500">
            Pareto-optimal model selection, zero-persistence PII redaction, and
            immutable tenant budget ledger for team{" "}
            <span className="font-mono text-slate-700">{teamId}</span>.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void fetchSnapshot()}
          disabled={loading}
          className="rounded-md border border-slate-300 bg-slate-50 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
        >
          {loading ? "Refreshing..." : "Refresh"}
        </button>
      </header>

      {ledger && (
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
          <div className="flex items-center justify-between text-sm">
            <span className="font-medium text-slate-700">
              Immutable Token Budget Ledger (v{ledger.version})
            </span>
            <span className="font-mono text-slate-900">
              {ledger.tokensConsumed.toLocaleString()} /{" "}
              {ledger.tokenQuota.toLocaleString()} tokens ({budgetPct}%)
            </span>
          </div>
          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-200">
            <div
              className={`h-full transition-all ${
                budgetPct >= 90 ? "bg-red-600" : "bg-emerald-600"
              }`}
              style={{ width: `${budgetPct}%` }}
            />
          </div>
          <p className="mt-2 text-xs text-slate-500">
            Total Cost: ${(ledger.costMicrosConsumed / 1_000_000).toFixed(6)} ·
            Soft-deleting traces never refunds consumed tokens.
          </p>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
        >
          {error}
        </div>
      )}

      {statusMessage && (
        <div
          role="status"
          className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
        >
          {statusMessage}
        </div>
      )}

      <form onSubmit={handleRouteSubmit} className="space-y-4">
        <div>
          <label
            htmlFor="ai-router-prompt"
            className="block text-sm font-medium text-slate-700"
          >
            Prompt (DLP auto-redacts emails, SSNs, credit cards, and API keys)
          </label>
          <textarea
            id="ai-router-prompt"
            rows={3}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Summarize contract terms for jane@example.com..."
            className="mt-1 w-full rounded-md border border-slate-300 p-2.5 text-sm text-slate-900 focus:border-slate-500 focus:outline-none"
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label className="text-xs text-slate-600">
            Quality Weight ({qualityWeight})
            <input
              type="number"
              step="0.1"
              min="0"
              max="1"
              value={qualityWeight}
              onChange={(e) => setQualityWeight(Number(e.target.value))}
              className="mt-1 w-full rounded border border-slate-300 px-2 py-1 text-sm"
            />
          </label>
          <label className="text-xs text-slate-600">
            Cost Weight ({costWeight})
            <input
              type="number"
              step="0.1"
              min="0"
              max="1"
              value={costWeight}
              onChange={(e) => setCostWeight(Number(e.target.value))}
              className="mt-1 w-full rounded border border-slate-300 px-2 py-1 text-sm"
            />
          </label>
          <label className="text-xs text-slate-600">
            Latency Weight ({latencyWeight})
            <input
              type="number"
              step="0.1"
              min="0"
              max="1"
              value={latencyWeight}
              onChange={(e) => setLatencyWeight(Number(e.target.value))}
              className="mt-1 w-full rounded border border-slate-300 px-2 py-1 text-sm"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={degradedMode}
              onChange={(e) => setDegradedMode(e.target.checked)}
              className="rounded border-slate-300"
            />
            Degraded Mode (still excludes all cooled-down models)
          </label>

          <input
            type="text"
            value={cooledDownInput}
            onChange={(e) => setCooledDownInput(e.target.value)}
            placeholder="Cooled-down models (comma-separated)"
            className="flex-1 rounded-md border border-slate-300 px-3 py-1.5 text-sm"
          />

          <button
            type="submit"
            disabled={submitting}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? "Routing..." : "Route & Redact"}
          </button>
        </div>
      </form>

      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase text-slate-500">
            <tr>
              <th className="px-3 py-2">Model</th>
              <th className="px-3 py-2">Pareto</th>
              <th className="px-3 py-2">DLP</th>
              <th className="px-3 py-2">Tokens</th>
              <th className="px-3 py-2">Latency</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {traces.length === 0 ? (
              <tr>
                <td
                  colSpan={7}
                  className="px-3 py-6 text-center text-sm text-slate-400"
                >
                  No routing traces recorded yet.
                </td>
              </tr>
            ) : (
              traces.map((trace) => (
                <tr key={trace.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2 font-mono text-xs text-slate-800">
                    {trace.selectedModel}
                  </td>
                  <td className="px-3 py-2">{trace.paretoScore.toFixed(3)}</td>
                  <td className="px-3 py-2">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                        trace.dlpRedactionCount > 0
                          ? "bg-amber-100 text-amber-800"
                          : "bg-slate-100 text-slate-600"
                      }`}
                    >
                      {trace.dlpRedactionCount} redacted
                    </span>
                  </td>
                  <td className="px-3 py-2 font-mono text-xs">
                    {trace.promptTokens + trace.completionTokens}
                  </td>
                  <td className="px-3 py-2 font-mono text-xs">
                    {trace.serverLatencyMs} ms
                  </td>
                  <td className="px-3 py-2 text-xs font-medium">
                    {trace.status} (v{trace.version})
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => void handlePatchStatus(trace, "BLOCKED")}
                        className="rounded border border-slate-300 px-2 py-1 text-xs text-slate-700 hover:bg-slate-100"
                      >
                        Flag
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleSoftDelete(trace)}
                        className="rounded border border-red-200 px-2 py-1 text-xs text-red-700 hover:bg-red-50"
                      >
                        Archive
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export default AiRouterDlpPanel;
