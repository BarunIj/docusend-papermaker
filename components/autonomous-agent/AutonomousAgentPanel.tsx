"use client";

import React, { useCallback, useEffect, useState } from "react";

interface AgentRunRow {
  id: string;
  goalSummary: string;
  maxSteps: number;
  stepsExecuted: number;
  spinUpMs: number;
  status: string;
  version: number;
}

export function AutonomousAgentPanel({ teamId }: { teamId: string }) {
  const [items, setItems] = useState<AgentRunRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [degraded, setDegraded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [goalSummary, setGoalSummary] = useState(
    "Audit Q4 investor data room links and redact stale tokens",
  );
  const [maxSteps, setMaxSteps] = useState(6);
  const [submitting, setSubmitting] = useState(false);

  const loadRuns = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/v2/docusend_papermaker/autonomous-agent?teamId=${encodeURIComponent(teamId)}`,
        { cache: "no-store" },
      );
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error?.message ?? `Request failed (${res.status})`);
        setItems([]);
      } else {
        setItems(Array.isArray(data.items) ? data.items : []);
        setDegraded(Boolean(data.degraded));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error");
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadRuns();
  }, [loadRuns]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/v2/docusend_papermaker/autonomous-agent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          idempotencyKey: `agent-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          goalSummary,
          maxSteps,
          spinUpMs: 620,
          planNodes: [
            { id: "plan", action: "enumerate_links", dependsOn: [] },
            { id: "verify", action: "check_expiry", dependsOn: ["plan"] },
            { id: "apply", action: "emit_report", dependsOn: ["verify"] },
          ],
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error?.message ?? `Create failed (${res.status})`);
      } else {
        await loadRuns();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Create failed");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleAdvance(row: AgentRunRow) {
    setError(null);
    const nextSteps = Math.min(row.maxSteps, row.stepsExecuted + 1);
    const nextStatus = nextSteps >= row.maxSteps ? "COMPLETED" : "RUNNING";
    const res = await fetch("/api/v2/docusend_papermaker/autonomous-agent", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        teamId,
        id: row.id,
        expectedVersion: row.version,
        status: nextStatus,
        stepsExecuted: nextSteps,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data?.error?.message ?? `Update failed (${res.status})`);
      return;
    }
    await loadRuns();
  }

  async function handleDelete(id: string) {
    setError(null);
    const res = await fetch(
      `/api/v2/docusend_papermaker/autonomous-agent?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(id)}`,
      { method: "DELETE" },
    );
    const data = await res.json();
    if (!res.ok) {
      setError(data?.error?.message ?? `Delete failed (${res.status})`);
      return;
    }
    await loadRuns();
  }

  return (
    <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            R35-F35 Self-Optimizing Autonomous Domain Agent v2
          </h2>
          <p className="text-xs text-slate-500">
            Bounded acyclic plan-execute DAG · Step budget guard · SLA &lt; 1.5s
            sandbox spin-up
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadRuns()}
          className="rounded border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          Refresh
        </button>
      </div>

      {degraded && (
        <div
          role="status"
          className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800"
        >
          Degraded mode active: circuit breaker observed elevated errors.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700"
        >
          {error}
        </div>
      )}

      <form
        onSubmit={(e) => void handleCreate(e)}
        className="flex flex-wrap items-end gap-3"
      >
        <label className="flex-1 text-xs text-slate-700">
          Goal Summary
          <input
            type="text"
            value={goalSummary}
            onChange={(e) => setGoalSummary(e.target.value)}
            className="mt-1 block w-full rounded border border-slate-300 px-2 py-1 text-sm"
          />
        </label>
        <label className="text-xs text-slate-700">
          Max Steps
          <input
            type="number"
            min={3}
            max={32}
            value={maxSteps}
            onChange={(e) => setMaxSteps(Number(e.target.value))}
            className="mt-1 block w-24 rounded border border-slate-300 px-2 py-1 text-sm"
          />
        </label>
        <button
          type="submit"
          disabled={submitting}
          className="rounded bg-slate-900 px-4 py-1.5 text-sm font-medium text-white disabled:opacity-50"
        >
          {submitting ? "Planning..." : "Launch Agent Run"}
        </button>
      </form>

      {loading ? (
        <p className="text-sm text-slate-500">Loading agent runs...</p>
      ) : items.length === 0 ? (
        <p className="text-sm text-slate-500">
          No autonomous agent runs recorded for team {teamId}.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 text-slate-500">
              <tr>
                <th className="py-2 pr-3">Goal</th>
                <th className="py-2 pr-3">Steps</th>
                <th className="py-2 pr-3">Spin-Up</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((row) => (
                <tr key={row.id}>
                  <td className="py-2 pr-3">{row.goalSummary}</td>
                  <td className="py-2 pr-3">
                    {row.stepsExecuted} / {row.maxSteps}
                  </td>
                  <td className="py-2 pr-3">{row.spinUpMs}ms</td>
                  <td className="py-2 pr-3">
                    {row.status} (v{row.version})
                  </td>
                  <td className="space-x-2 py-2">
                    <button
                      type="button"
                      onClick={() => void handleAdvance(row)}
                      disabled={row.status === "COMPLETED"}
                      className="rounded border border-slate-300 px-2 py-0.5 text-xs disabled:opacity-40"
                    >
                      Step
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(row.id)}
                      className="rounded border border-red-300 px-2 py-0.5 text-xs text-red-700"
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
