"use client";

import { useCallback, useEffect, useState } from "react";

interface AuditItem {
  id: string;
  modelId: string;
  modality: string;
  weightLicense: string;
  commercialSafe: boolean;
  deploymentTier: string;
  vramGb: number;
  costPer1kDocsUsd: number;
  grossMarginPct: number;
  status: string;
  auditDigestHex: string;
  version: number;
  createdAt: string;
}

interface TenantHealth {
  teamId: string;
  degraded: boolean;
  circuitState: "CLOSED" | "OPEN";
  recentFailures: number;
  availableTokens: number;
}

interface ListResponse {
  audits: AuditItem[];
  health: TenantHealth;
}

const PRESET_MODELS = [
  {
    modelId: "Granite-Docling-V2-2B",
    modality: "VISION_DOCUMENT",
    weightLicense: "Apache-2.0",
    vramGb: 8,
  },
  {
    modelId: "Qwen3-30B-A3B",
    modality: "TEXT_REASONING",
    weightLicense: "Apache-2.0",
    vramGb: 24,
  },
  {
    modelId: "Qwen3.5-4B",
    modality: "TEXT_EXTRACTION",
    weightLicense: "Apache-2.0",
    vramGb: 10,
  },
  {
    modelId: "Qwen3-Embedding-0.6B",
    modality: "EMBEDDING",
    weightLicense: "Apache-2.0",
    vramGb: 2,
  },
  {
    modelId: "LightGBM",
    modality: "TABULAR_CLASSIFICATION",
    weightLicense: "MIT",
    vramGb: 1,
  },
  {
    modelId: "Qwen3Guard-Stream",
    modality: "SAFETY_GUARDRAIL",
    weightLicense: "Apache-2.0",
    vramGb: 6,
  },
] as const;

const TIERS = ["BUDGET_A40", "BALANCED_L40S", "ENTERPRISE_H100"] as const;

export function AiModelLicensingPanel({ teamId }: { teamId: string }) {
  const [audits, setAudits] = useState<AuditItem[]>([]);
  const [health, setHealth] = useState<TenantHealth | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [selectedPreset, setSelectedPreset] = useState<string>(
    PRESET_MODELS[0].modelId,
  );
  const [deploymentTier, setDeploymentTier] =
    useState<(typeof TIERS)[number]>("BALANCED_L40S");

  const loadAudits = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/v2/docusend_papermaker/ai-model-licensing?teamId=${encodeURIComponent(teamId)}`,
        { cache: "no-store" },
      );
      const data = await res.json();
      if (!res.ok) {
        setError(data?.message ?? `Request failed (${res.status}).`);
        return;
      }
      const payload = data as ListResponse;
      setAudits(payload.audits ?? []);
      setHealth(payload.health ?? null);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Failed to load AI model license audits.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadAudits();
  }, [loadAudits]);

  async function handleCreateAudit() {
    const preset =
      PRESET_MODELS.find((m) => m.modelId === selectedPreset) ??
      PRESET_MODELS[0];
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        "/api/v2/docusend_papermaker/ai-model-licensing",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": `${teamId}-${preset.modelId}-${deploymentTier}-${Date.now()}`,
          },
          body: JSON.stringify({
            teamId,
            modelId: preset.modelId,
            modality: preset.modality,
            weightLicense: preset.weightLicense,
            deploymentTier,
            vramGb: preset.vramGb,
          }),
        },
      );
      const data = await res.json();
      if (!res.ok) {
        setError(data?.message ?? `Audit creation failed (${res.status}).`);
        return;
      }
      setNotice(`Approved audit recorded for ${preset.modelId}.`);
      await loadAudits();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to submit license audit.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeleteAudit(id: string) {
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/v2/docusend_papermaker/ai-model-licensing?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(id)}`,
        { method: "DELETE" },
      );
      const data = await res.json();
      if (!res.ok) {
        setError(data?.message ?? `Delete failed (${res.status}).`);
        return;
      }
      setNotice("Audit removed.");
      await loadAudits();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete audit.");
    }
  }

  return (
    <section
      aria-label="Open-Weight AI Model Licensing Audit"
      className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Open-Weight AI Model Research &amp; Licensing Audit
          </h2>
          <p className="text-xs text-slate-500">
            Commercial-safe weight verification and GPU unit economics for team{" "}
            <span className="font-mono">{teamId}</span>.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAudits()}
          disabled={loading}
          className="rounded border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Refresh
        </button>
      </div>

      {health?.degraded && (
        <div
          role="alert"
          className="mb-4 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900"
        >
          Degraded mode active (circuit: {health.circuitState}, recent failures:{" "}
          {health.recentFailures}).
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mb-4 rounded border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800"
        >
          {error}
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="mb-4 rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-800"
        >
          {notice}
        </div>
      )}

      <div className="mb-5 flex flex-wrap items-end gap-3 rounded border border-slate-100 bg-slate-50 p-3">
        <label className="flex flex-col text-xs text-slate-700">
          Model
          <select
            value={selectedPreset}
            onChange={(e) => setSelectedPreset(e.target.value)}
            className="mt-1 rounded border border-slate-300 bg-white px-2 py-1.5 text-xs"
          >
            {PRESET_MODELS.map((m) => (
              <option key={m.modelId} value={m.modelId}>
                {m.modelId} ({m.weightLicense})
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col text-xs text-slate-700">
          GPU Tier
          <select
            value={deploymentTier}
            onChange={(e) =>
              setDeploymentTier(e.target.value as (typeof TIERS)[number])
            }
            className="mt-1 rounded border border-slate-300 bg-white px-2 py-1.5 text-xs"
          >
            {TIERS.map((tier) => (
              <option key={tier} value={tier}>
                {tier}
              </option>
            ))}
          </select>
        </label>

        <button
          type="button"
          onClick={() => void handleCreateAudit()}
          disabled={submitting}
          className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {submitting ? "Auditing..." : "Run License Audit"}
        </button>
      </div>

      {loading ? (
        <p className="py-6 text-center text-xs text-slate-500">
          Loading AI model license audits...
        </p>
      ) : audits.length === 0 ? (
        <p className="py-6 text-center text-xs text-slate-500">
          No model license audits recorded yet for this team.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-600">
                <th className="py-2 pr-3 font-medium">Model</th>
                <th className="py-2 pr-3 font-medium">License</th>
                <th className="py-2 pr-3 font-medium">Tier</th>
                <th className="py-2 pr-3 font-medium">VRAM</th>
                <th className="py-2 pr-3 font-medium">$/1k Docs</th>
                <th className="py-2 pr-3 font-medium">Margin</th>
                <th className="py-2 pr-3 font-medium">Status</th>
                <th className="py-2 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {audits.map((item) => (
                <tr key={item.id} className="border-b border-slate-100">
                  <td className="py-2 pr-3 font-medium text-slate-900">
                    {item.modelId}
                  </td>
                  <td className="py-2 pr-3 text-slate-700">
                    {item.weightLicense}
                  </td>
                  <td className="py-2 pr-3 font-mono text-[11px] text-slate-700">
                    {item.deploymentTier}
                  </td>
                  <td className="py-2 pr-3 text-slate-700">{item.vramGb} GB</td>
                  <td className="py-2 pr-3 text-slate-700">
                    ${item.costPer1kDocsUsd.toFixed(4)}
                  </td>
                  <td className="py-2 pr-3 text-slate-700">
                    {item.grossMarginPct.toFixed(2)}%
                  </td>
                  <td className="py-2 pr-3">
                    <span className="rounded bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
                      {item.status}
                    </span>
                  </td>
                  <td className="py-2">
                    <button
                      type="button"
                      onClick={() => void handleDeleteAudit(item.id)}
                      className="text-xs font-medium text-red-600 hover:text-red-800"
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
