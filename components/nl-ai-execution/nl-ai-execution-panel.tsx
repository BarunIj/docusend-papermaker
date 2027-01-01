"use client";

import React, { useCallback, useEffect, useState } from "react";

interface NlPlanItem {
  id: string;
  promptText: string;
  status: string;
  requiresHitlApproval: boolean;
  version: number;
}

export function NlAiExecutionPanel({ teamId }: { teamId: string }) {
  const [plans, setPlans] = useState<NlPlanItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [degraded, setDegraded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [promptText, setPromptText] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const loadPlans = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/v2/docusend_papermaker/nl-ai-execution?teamId=${encodeURIComponent(teamId)}`,
        { cache: "no-store" },
      );
      if (res.status === 503) {
        setDegraded(true);
        setError("NL AI execution service is temporarily degraded.");
        return;
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Request failed (${res.status})`);
      }
      const data = await res.json();
      setPlans(Array.isArray(data.plans) ? data.plans : []);
      setDegraded(Boolean(data.degraded));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load execution plans.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadPlans();
  }, [loadPlans]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/v2/docusend_papermaker/nl-ai-execution?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            promptText,
            steps: [
              {
                id: "step_1",
                tool: "provision_vdr_room",
                mode: "DETERMINISTIC",
                dependsOn: [],
                requiresExternalInvite: false,
              },
              {
                id: "step_2",
                tool: "mint_tracked_link",
                mode: "AGENTIC",
                dependsOn: ["step_1"],
                requiresExternalInvite: true,
              },
            ],
          }),
        },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Create failed (${res.status})`);
      }
      setPromptText("");
      await loadPlans();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create plan.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleAction = async (
    item: NlPlanItem,
    action: "APPROVE_HITL" | "EXECUTE_PLAN" | "FREEZE_REVOKE",
  ) => {
    setError(null);
    try {
      const res = await fetch(
        `/api/v2/docusend_papermaker/nl-ai-execution?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            id: item.id,
            expectedVersion: item.version,
            action,
          }),
        },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Action failed (${res.status})`);
      }
      await loadPlans();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update plan.");
    }
  };

  return (
    <section
      aria-label="R35-F80 Autonomous Natural-Language AI Execution"
      className="rounded-lg border p-4 space-y-4"
    >
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold">
            R35-F80 · Autonomous Natural-Language AI Execution
          </h2>
          <p className="text-sm text-gray-500">
            Deterministic + agentic VDR execution DAG with HITL deal-owner
            approval and 1-click freeze.
          </p>
        </div>
        {degraded && (
          <span
            role="status"
            className="rounded bg-amber-100 px-2 py-1 text-xs font-medium text-amber-800"
          >
            Degraded Mode
          </span>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-700"
        >
          {error}
        </div>
      )}

      <form onSubmit={handleCreate} className="space-y-2">
        <textarea
          aria-label="Natural Language Brief"
          placeholder="e.g. Build a Series A VDR, gate behind NDA + email verification, watermark per VC..."
          value={promptText}
          onChange={(e) => setPromptText(e.target.value)}
          required
          className="w-full rounded border px-3 py-2 text-sm"
        />
        <button
          type="submit"
          disabled={submitting}
          className="rounded bg-black px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          {submitting ? "Planning Execution DAG..." : "Plan NL VDR Execution"}
        </button>
      </form>

      {loading ? (
        <p className="text-sm text-gray-500">Loading execution plans...</p>
      ) : plans.length === 0 ? (
        <p className="text-sm text-gray-500">
          No NL execution plans created yet.
        </p>
      ) : (
        <ul className="divide-y rounded border">
          {plans.map((p) => (
            <li
              key={p.id}
              className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm"
            >
              <div>
                <p className="font-medium">{p.promptText}</p>
                <p className="text-xs text-gray-500">
                  Status: {p.status} · HITL Required:{" "}
                  {p.requiresHitlApproval ? "Yes" : "No"} · v{p.version}
                </p>
              </div>
              <div className="flex gap-2">
                {p.status === "AWAITING_HITL_APPROVAL" && (
                  <button
                    type="button"
                    onClick={() => handleAction(p, "APPROVE_HITL")}
                    className="rounded border px-2 py-1 text-xs font-medium"
                  >
                    Approve HITL
                  </button>
                )}
                {p.status === "APPROVED" && (
                  <button
                    type="button"
                    onClick={() => handleAction(p, "EXECUTE_PLAN")}
                    className="rounded bg-green-700 px-2 py-1 text-xs font-medium text-white"
                  >
                    Execute
                  </button>
                )}
                {p.status !== "FROZEN" && (
                  <button
                    type="button"
                    onClick={() => handleAction(p, "FREEZE_REVOKE")}
                    className="rounded border border-red-400 px-2 py-1 text-xs font-medium text-red-700"
                  >
                    1-Click Freeze
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
