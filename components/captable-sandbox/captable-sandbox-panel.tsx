"use client";

import React, { useCallback, useEffect, useState } from "react";

interface ArrProjectionYear {
  year: 1 | 2 | 3;
  arrUsd: number;
  grossProfitUsd: number;
}

interface ScenarioOutput {
  postMoneyValuationUsd: number;
  investorOwnershipPct: number;
  optionPoolPct: number;
  optionPoolDilutionPct: number;
  existingHoldersOwnershipPct: number;
  baseArrUsd: number;
  projections: ArrProjectionYear[];
  allowRawSheetExport: false;
  computedAt: string;
}

interface SliderRange {
  min: number;
  max: number;
}

interface SliderBounds {
  preMoneyValuationUsd: SliderRange;
  newInvestmentUsd: SliderRange;
  optionPoolPct: SliderRange;
  revenueGrowthPct: SliderRange;
  grossMarginPct: SliderRange;
}

interface SandboxModel {
  id: string;
  teamId: string;
  dataroomId: string;
  name: string;
  status: string;
  preMoneyValuationUsd: number;
  newInvestmentUsd: number;
  optionPoolPct: number;
  revenueGrowthPct: number;
  grossMarginPct: number;
  boundsJson: SliderBounds;
  scenarioOutputJson: ScenarioOutput;
  goldenCellParityHash: string;
  allowRawSheetExport: boolean;
  version: number;
}

interface SandboxModelView {
  model: SandboxModel;
  goldenCellParity: {
    valid: boolean;
    expectedHash: string;
    computedHash: string;
  };
  degraded: boolean;
}

export interface CapTableSandboxPanelProps {
  teamId: string;
  dataroomId?: string;
}

const API_BASE = "/api/v2/docusend_papermaker/captable-sandbox";

const DEFAULT_BOUNDS: SliderBounds = {
  preMoneyValuationUsd: { min: 500_000, max: 5_000_000_000 },
  newInvestmentUsd: { min: 50_000, max: 1_000_000_000 },
  optionPoolPct: { min: 0, max: 35 },
  revenueGrowthPct: { min: -50, max: 300 },
  grossMarginPct: { min: 0, max: 100 },
};

function formatCurrency(amount: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(amount);
}

export function CapTableSandboxPanel({
  teamId,
  dataroomId,
}: CapTableSandboxPanelProps) {
  const [models, setModels] = useState<SandboxModelView[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [simulating, setSimulating] = useState<boolean>(false);
  const [degraded, setDegraded] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const [preMoney, setPreMoney] = useState<number>(10_000_000);
  const [newInvestment, setNewInvestment] = useState<number>(2_500_000);
  const [optionPool, setOptionPool] = useState<number>(10);
  const [revenueGrowth, setRevenueGrowth] = useState<number>(45);
  const [grossMargin, setGrossMargin] = useState<number>(75);

  const [simOutput, setSimOutput] = useState<ScenarioOutput | null>(null);
  const [parityHash, setParityHash] = useState<string | null>(null);
  const [parityValid, setParityValid] = useState<boolean | null>(null);

  const fetchModels = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ teamId });
      if (dataroomId) params.set("dataroomId", dataroomId);
      const res = await fetch(`${API_BASE}?${params.toString()}`, {
        method: "GET",
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.message ?? `Request failed (${res.status}).`);
        if (res.status === 503) setDegraded(true);
        return;
      }
      const list: SandboxModelView[] = data.models ?? [];
      setModels(list);
      setDegraded(Boolean(data.degraded));
      if (list.length > 0) {
        const first = list[0];
        setSelectedId((prev) => prev ?? first.model.id);
        setPreMoney(first.model.preMoneyValuationUsd);
        setNewInvestment(first.model.newInvestmentUsd);
        setOptionPool(first.model.optionPoolPct);
        setRevenueGrowth(first.model.revenueGrowthPct);
        setGrossMargin(first.model.grossMarginPct);
        setSimOutput(first.model.scenarioOutputJson);
        setParityHash(first.goldenCellParity.computedHash);
        setParityValid(first.goldenCellParity.valid);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load sandbox models.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId, dataroomId]);

  useEffect(() => {
    void fetchModels();
  }, [fetchModels]);

  const activeView =
    models.find((v) => v.model.id === selectedId) ?? models[0] ?? null;
  const bounds: SliderBounds = activeView?.model.boundsJson ?? DEFAULT_BOUNDS;

  const runSimulation = async () => {
    if (!activeView) return;
    setSimulating(true);
    setError(null);
    try {
      const res = await fetch(API_BASE, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "simulate",
          teamId,
          id: activeView.model.id,
          preMoneyValuationUsd: preMoney,
          newInvestmentUsd: newInvestment,
          optionPoolPct: optionPool,
          revenueGrowthPct: revenueGrowth,
          grossMarginPct: grossMargin,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.message ?? `Simulation failed (${res.status}).`);
        if (res.status === 503) setDegraded(true);
        return;
      }
      setDegraded(Boolean(data.degraded));
      setSimOutput(data.scenarioOutput);
      setParityHash(data.goldenCellParityHash);
      setParityValid(Boolean(data.goldenCellParityValid));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to simulate scenario.",
      );
    } finally {
      setSimulating(false);
    }
  };

  if (loading) {
    return (
      <section className="rounded-lg border p-6" aria-busy="true">
        <p className="text-sm text-muted-foreground">
          Loading dynamic cap-table sandbox models...
        </p>
      </section>
    );
  }

  return (
    <section className="space-y-4 rounded-lg border p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">
            Dynamic Cap-Table &amp; Financial Model Sandbox
          </h2>
          <p className="text-xs text-muted-foreground">
            Read-only deterministic sensitivity engine. Raw .xlsx export is
            strictly disabled.
          </p>
        </div>
        <span className="rounded bg-slate-100 px-2 py-1 text-xs font-medium text-slate-700">
          0 Raw .xlsx Export Enforced
        </span>
      </div>

      {degraded && (
        <div
          role="status"
          className="rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
        >
          Degraded mode active for this tenant. Some live simulations may be
          temporarily throttled or unavailable.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-900"
        >
          {error}
        </div>
      )}

      {models.length === 0 ? (
        <div className="rounded border border-dashed p-6 text-center text-sm text-muted-foreground">
          No cap-table sandbox models found for this workspace.
        </div>
      ) : (
        <div className="grid gap-6 md:grid-cols-2">
          <div className="space-y-4">
            <div>
              <label className="mb-1 block text-xs font-medium">
                Active Model
              </label>
              <select
                className="w-full rounded border px-3 py-2 text-sm"
                value={activeView?.model.id ?? ""}
                onChange={(e) => {
                  const next = models.find(
                    (v) => v.model.id === e.target.value,
                  );
                  if (!next) return;
                  setSelectedId(next.model.id);
                  setPreMoney(next.model.preMoneyValuationUsd);
                  setNewInvestment(next.model.newInvestmentUsd);
                  setOptionPool(next.model.optionPoolPct);
                  setRevenueGrowth(next.model.revenueGrowthPct);
                  setGrossMargin(next.model.grossMarginPct);
                  setSimOutput(next.model.scenarioOutputJson);
                  setParityHash(next.goldenCellParity.computedHash);
                  setParityValid(next.goldenCellParity.valid);
                }}
              >
                {models.map((v) => (
                  <option key={v.model.id} value={v.model.id}>
                    {v.model.name} (v{v.model.version})
                  </option>
                ))}
              </select>
            </div>

            <label className="block space-y-1 text-xs">
              <span className="flex justify-between font-medium">
                <span>Pre-Money Valuation</span>
                <span>{formatCurrency(preMoney)}</span>
              </span>
              <input
                type="range"
                className="w-full"
                min={bounds.preMoneyValuationUsd.min}
                max={bounds.preMoneyValuationUsd.max}
                step={250_000}
                value={preMoney}
                onChange={(e) => setPreMoney(Number(e.target.value))}
              />
            </label>

            <label className="block space-y-1 text-xs">
              <span className="flex justify-between font-medium">
                <span>New Investment</span>
                <span>{formatCurrency(newInvestment)}</span>
              </span>
              <input
                type="range"
                className="w-full"
                min={bounds.newInvestmentUsd.min}
                max={bounds.newInvestmentUsd.max}
                step={50_000}
                value={newInvestment}
                onChange={(e) => setNewInvestment(Number(e.target.value))}
              />
            </label>

            <label className="block space-y-1 text-xs">
              <span className="flex justify-between font-medium">
                <span>Option Pool (%)</span>
                <span>{optionPool}%</span>
              </span>
              <input
                type="range"
                className="w-full"
                min={bounds.optionPoolPct.min}
                max={bounds.optionPoolPct.max}
                step={0.5}
                value={optionPool}
                onChange={(e) => setOptionPool(Number(e.target.value))}
              />
            </label>

            <label className="block space-y-1 text-xs">
              <span className="flex justify-between font-medium">
                <span>Annual Revenue Growth (%)</span>
                <span>{revenueGrowth}%</span>
              </span>
              <input
                type="range"
                className="w-full"
                min={bounds.revenueGrowthPct.min}
                max={bounds.revenueGrowthPct.max}
                step={1}
                value={revenueGrowth}
                onChange={(e) => setRevenueGrowth(Number(e.target.value))}
              />
            </label>

            <label className="block space-y-1 text-xs">
              <span className="flex justify-between font-medium">
                <span>Gross Margin (%)</span>
                <span>{grossMargin}%</span>
              </span>
              <input
                type="range"
                className="w-full"
                min={bounds.grossMarginPct.min}
                max={bounds.grossMarginPct.max}
                step={1}
                value={grossMargin}
                onChange={(e) => setGrossMargin(Number(e.target.value))}
              />
            </label>

            <button
              type="button"
              disabled={simulating}
              onClick={() => void runSimulation()}
              className="rounded bg-slate-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
            >
              {simulating ? "Simulating..." : "Run Read-Only Scenario"}
            </button>
          </div>

          <div className="space-y-4">
            {simOutput && (
              <div className="space-y-3 rounded border bg-slate-50 p-4 text-sm">
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">
                    Post-Money Valuation
                  </span>
                  <span className="font-semibold">
                    {formatCurrency(simOutput.postMoneyValuationUsd)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">
                    Investor Ownership
                  </span>
                  <span className="font-semibold">
                    {simOutput.investorOwnershipPct}%
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">
                    Option Pool Dilution
                  </span>
                  <span className="font-semibold">
                    {simOutput.optionPoolDilutionPct}%
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">
                    Existing Holders
                  </span>
                  <span className="font-semibold">
                    {simOutput.existingHoldersOwnershipPct}%
                  </span>
                </div>

                <div className="border-t pt-3">
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-600">
                    3-Year ARR &amp; Gross Profit Projection
                  </p>
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b text-slate-500">
                        <th className="py-1">Year</th>
                        <th className="py-1">ARR</th>
                        <th className="py-1">Gross Profit</th>
                      </tr>
                    </thead>
                    <tbody>
                      {simOutput.projections.map((p) => (
                        <tr key={p.year} className="border-b last:border-0">
                          <td className="py-1 font-medium">Y{p.year}</td>
                          <td className="py-1">{formatCurrency(p.arrUsd)}</td>
                          <td className="py-1">
                            {formatCurrency(p.grossProfitUsd)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="border-t pt-2 text-xs">
                  <span className="font-medium">Golden-Cell Parity: </span>
                  <span
                    className={
                      parityValid ? "text-emerald-700" : "text-red-700"
                    }
                  >
                    {parityValid ? "VERIFIED" : "MISMATCH"}
                  </span>
                  {parityHash && (
                    <code className="mt-1 block break-all rounded bg-white p-1 text-[10px] text-slate-600">
                      {parityHash}
                    </code>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
