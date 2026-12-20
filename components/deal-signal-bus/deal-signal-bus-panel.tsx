"use client";

import React, { useCallback, useEffect, useState } from "react";

interface DeadLetterEntry {
  id: string;
  signalId: string;
  reason: string;
  retryCount: number;
  failedAt: string;
  payloadHash: string;
}

interface SubscriptionRow {
  id: string;
  teamId: string;
  targetUrl: string;
  workflowBusTarget: string;
  status: string;
  minDwellSeconds: number;
  maxRetries: number;
  retryCount: number;
  deadLetterCount: number;
  lastSignatureHex: string;
  deadLetterQueueJson: DeadLetterEntry[];
  version: number;
}

interface UsageEventRow {
  id: string;
  eventType: string;
  actorId: string;
  units: number;
  eventHash: string;
  createdAt: string;
}

const API_BASE = "/api/v2/docusend_papermaker/deal-signal-bus";

export function DealSignalBusPanel({ teamId }: { teamId: string }) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [degraded, setDegraded] = useState(false);
  const [subscriptions, setSubscriptions] = useState<SubscriptionRow[]>([]);
  const [usageEvents, setUsageEvents] = useState<UsageEventRow[]>([]);
  const [targetUrl, setTargetUrl] = useState("");
  const [workflowBusTarget, setWorkflowBusTarget] = useState("R03_N8N");
  const [minDwellSeconds, setMinDwellSeconds] = useState(120);
  const [submitting, setSubmitting] = useState(false);

  const loadState = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}`,
        { cache: "no-store" },
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          message?: string;
        };
        throw new Error(body.message || `Request failed (${res.status})`);
      }
      const data = (await res.json()) as {
        subscriptions: SubscriptionRow[];
        usageEvents: UsageEventRow[];
        degraded?: boolean;
      };
      setSubscriptions(data.subscriptions ?? []);
      setUsageEvents(data.usageEvents ?? []);
      setDegraded(Boolean(data.degraded));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load deal signal bus.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(API_BASE, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          targetUrl,
          workflowBusTarget,
          minDwellSeconds,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          message?: string;
        };
        throw new Error(body.message || `Create failed (${res.status})`);
      }
      setTargetUrl("");
      await loadState();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to create subscription.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDelete(sub: SubscriptionRow) {
    setError(null);
    try {
      const res = await fetch(API_BASE, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ teamId, id: sub.id, version: sub.version }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          message?: string;
        };
        throw new Error(body.message || `Delete failed (${res.status})`);
      }
      await loadState();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to delete subscription.",
      );
    }
  }

  return (
    <section
      className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm"
      data-testid="deal-signal-bus-panel"
    >
      <header className="mb-4 flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Deal Signal Webhook &amp; R03 Workflow Bus
          </h2>
          <p className="text-xs text-slate-500">
            HMAC-SHA256 signed CloudEvents 1.0 delivery with R38 dwell noise
            filtering and dead-letter queue isolation.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadState()}
          className="rounded border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          Refresh
        </button>
      </header>

      {degraded && (
        <div
          role="status"
          className="mb-4 rounded border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900"
        >
          Degraded mode active: tenant circuit breaker is temporarily open due
          to repeated webhook delivery failures.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mb-4 rounded border border-red-300 bg-red-50 p-3 text-xs text-red-800"
        >
          {error}
        </div>
      )}

      <form
        onSubmit={handleCreate}
        className="mb-5 grid gap-3 rounded border border-slate-100 bg-slate-50 p-3 md:grid-cols-4"
      >
        <input
          type="url"
          required
          value={targetUrl}
          onChange={(e) => setTargetUrl(e.target.value)}
          placeholder="https://hooks.example.com/r03"
          className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs md:col-span-2"
        />
        <select
          value={workflowBusTarget}
          onChange={(e) => setWorkflowBusTarget(e.target.value)}
          className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
        >
          <option value="R03_N8N">R03 n8n</option>
          <option value="R03_TEMPORAL">R03 Temporal</option>
          <option value="R03_ZAPIER">R03 Zapier</option>
          <option value="WEBHOOK">Generic Webhook</option>
        </select>
        <div className="flex gap-2">
          <input
            type="number"
            min={0}
            value={minDwellSeconds}
            onChange={(e) => setMinDwellSeconds(Number(e.target.value))}
            aria-label="Minimum dwell seconds"
            className="w-20 rounded border border-slate-300 bg-white px-2 py-1.5 text-xs"
          />
          <button
            type="submit"
            disabled={submitting}
            className="flex-1 rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? "Adding..." : "Add Route"}
          </button>
        </div>
      </form>

      {loading ? (
        <p className="py-6 text-center text-xs text-slate-500">
          Loading deal signal subscriptions...
        </p>
      ) : subscriptions.length === 0 ? (
        <p className="py-6 text-center text-xs text-slate-500">
          No deal signal subscriptions configured for this team yet.
        </p>
      ) : (
        <div className="space-y-2">
          {subscriptions.map((sub) => (
            <div
              key={sub.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 p-3 text-xs"
            >
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium text-slate-900">
                  {sub.targetUrl}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-500">
                  Target: {sub.workflowBusTarget} · Min dwell:{" "}
                  {sub.minDwellSeconds}s · Retries: {sub.retryCount}/
                  {sub.maxRetries} · DLQ: {sub.deadLetterCount} · v{sub.version}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[10px] text-slate-700">
                  {sub.status}
                </span>
                <button
                  type="button"
                  onClick={() => void handleDelete(sub)}
                  className="rounded border border-red-200 px-2 py-1 text-[11px] text-red-700 hover:bg-red-50"
                >
                  Delete
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {usageEvents.length > 0 && (
        <div className="mt-5 border-t border-slate-100 pt-3">
          <h3 className="mb-2 text-xs font-semibold text-slate-700">
            Immutable Usage Ledger ({usageEvents.length})
          </h3>
          <ul className="space-y-1 text-[11px] text-slate-600">
            {usageEvents.slice(0, 5).map((ev) => (
              <li key={ev.id} className="flex justify-between font-mono">
                <span>{ev.eventType}</span>
                <span className="text-slate-400">
                  {ev.eventHash.slice(0, 12)}...
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
