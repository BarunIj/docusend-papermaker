"use client";

import React, { useCallback, useEffect, useState } from "react";

const FUNDING_STAGES = [
  "SEED",
  "SERIES_A",
  "SERIES_B",
  "GROWTH",
  "MA",
] as const;

type FundingStage = (typeof FUNDING_STAGES)[number];

interface CohortSummary {
  id: string;
  teamId: string;
  cohortName: string;
  fundingStage: FundingStage;
  sector: string;
  sampleSizeK: number;
  kAnonymityMin: number;
  status: string;
  medianSlideCount: number;
  medianDwellSeconds: number;
  p75DwellSeconds: number;
  closeRatePct: number;
  cohortDigestHex: string;
  version: number;
  benchmarkMetricsJson?: {
    dwellDeltaVsClosedSeconds?: number;
    dwellDeltaPct?: number;
    closeRateDeltaPts?: number;
    baselineRef?: string;
    sampleBiasGuard?: string;
  };
}

interface ComparisonResult {
  cohortId: string;
  cohortName: string;
  estimatedDwellPercentile: number;
  dwellDeltaVsCohortMedianSeconds: number;
  dwellDeltaVsClosedDealsSeconds: number;
  slideDeltaVsCohortMedian: number;
  signal: "OUTPERFORMING" | "IN_LINE" | "BELOW_BENCHMARK";
}

type PanelState = "loading" | "ready" | "error";

const API_BASE = "/api/v2/docusend_papermaker/portfolio-benchmark";

export function PortfolioBenchmarkPanel({ teamId }: { teamId: string }) {
  const [state, setState] = useState<PanelState>("loading");
  const [cohorts, setCohorts] = useState<CohortSummary[]>([]);
  const [degraded, setDegraded] = useState(false);
  const [kAnonymityMin, setKAnonymityMin] = useState(20);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [stageFilter, setStageFilter] = useState<string>("");
  const [sectorFilter, setSectorFilter] = useState<string>("");
  const [comparison, setComparison] = useState<ComparisonResult | null>(null);
  const [roomDwellInput, setRoomDwellInput] = useState("290");
  const [roomSlidesInput, setRoomSlidesInput] = useState("18");

  const [formName, setFormName] = useState("");
  const [formStage, setFormStage] = useState<FundingStage>("SERIES_A");
  const [formSector, setFormSector] = useState("SAAS");
  const [formSampleSizeK, setFormSampleSizeK] = useState("25");
  const [formSlides, setFormSlides] = useState("18");
  const [formMedianDwell, setFormMedianDwell] = useState("280");
  const [formP75Dwell, setFormP75Dwell] = useState("390");
  const [formCloseRate, setFormCloseRate] = useState("26.5");
  const [submitting, setSubmitting] = useState(false);

  const loadCohorts = useCallback(async () => {
    setState("loading");
    setErrorMessage(null);
    try {
      const params = new URLSearchParams({ teamId });
      if (stageFilter) params.set("fundingStage", stageFilter);
      if (sectorFilter.trim()) params.set("sector", sectorFilter.trim());

      const res = await fetch(`${API_BASE}?${params.toString()}`, {
        method: "GET",
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) {
        setState("error");
        setErrorMessage(data?.message ?? `Request failed (${res.status})`);
        return;
      }
      setCohorts(Array.isArray(data?.cohorts) ? data.cohorts : []);
      setDegraded(Boolean(data?.degraded));
      setKAnonymityMin(
        typeof data?.kAnonymityMin === "number" ? data.kAnonymityMin : 20,
      );
      setState("ready");
    } catch (err) {
      setState("error");
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to load benchmarks.",
      );
    }
  }, [teamId, stageFilter, sectorFilter]);

  useEffect(() => {
    void loadCohorts();
  }, [loadCohorts]);

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setErrorMessage(null);
    try {
      const res = await fetch(API_BASE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          teamId,
          cohortName: formName.trim(),
          fundingStage: formStage,
          sector: formSector.trim(),
          sampleSizeK: Number(formSampleSizeK),
          medianSlideCount: Number(formSlides),
          medianDwellSeconds: Number(formMedianDwell),
          p75DwellSeconds: Number(formP75Dwell),
          closeRatePct: Number(formCloseRate),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMessage(data?.message ?? `Publish failed (${res.status})`);
        return;
      }
      setFormName("");
      await loadCohorts();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to publish cohort.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleCompare = async (cohortId: string) => {
    setErrorMessage(null);
    try {
      const res = await fetch(API_BASE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "compare",
          teamId,
          cohortId,
          roomSlideCount: Number(roomSlidesInput),
          roomMedianDwellSeconds: Number(roomDwellInput),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMessage(data?.message ?? `Comparison failed (${res.status})`);
        return;
      }
      setComparison(data?.comparison ?? null);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to compare room.",
      );
    }
  };

  const handleDelete = async (cohortId: string) => {
    setErrorMessage(null);
    try {
      const params = new URLSearchParams({ teamId, id: cohortId });
      const res = await fetch(`${API_BASE}?${params.toString()}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMessage(data?.message ?? `Delete failed (${res.status})`);
        return;
      }
      if (comparison?.cohortId === cohortId) {
        setComparison(null);
      }
      await loadCohorts();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to delete cohort.",
      );
    }
  };

  return (
    <section
      className="space-y-6 rounded-lg border border-neutral-200 bg-white p-6 shadow-sm"
      data-testid="portfolio-benchmark-panel"
    >
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-neutral-900">
            Cross-Room Portfolio Benchmark &amp; Telemetry
          </h2>
          <p className="text-sm text-neutral-600">
            Stratified by funding stage &amp; sector against R38 closed-deal
            baselines (k-anonymity enforced: k &ge; {kAnonymityMin}).
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadCohorts()}
          className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm font-medium text-neutral-700 hover:bg-neutral-50"
        >
          Refresh
        </button>
      </header>

      {degraded && (
        <div
          role="status"
          className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          Degraded mode active: telemetry ingestion is temporarily throttled for
          this workspace.
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="rounded-md border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900"
        >
          {errorMessage}
        </div>
      )}

      <div className="flex flex-wrap gap-3">
        <select
          aria-label="Filter by funding stage"
          value={stageFilter}
          onChange={(e) => setStageFilter(e.target.value)}
          className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm"
        >
          <option value="">All stages</option>
          {FUNDING_STAGES.map((stage) => (
            <option key={stage} value={stage}>
              {stage}
            </option>
          ))}
        </select>
        <input
          type="text"
          aria-label="Filter by sector"
          placeholder="Sector (e.g. SAAS)"
          value={sectorFilter}
          onChange={(e) => setSectorFilter(e.target.value)}
          className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm"
        />
      </div>

      {state === "loading" && (
        <p className="py-6 text-sm text-neutral-500">
          Loading portfolio benchmark cohorts...
        </p>
      )}

      {state === "error" && cohorts.length === 0 && (
        <div className="rounded-md border border-neutral-200 bg-neutral-50 p-4 text-sm text-neutral-700">
          Unable to load cohorts right now. Try refreshing.
        </div>
      )}

      {state === "ready" && cohorts.length === 0 && (
        <div className="rounded-md border border-dashed border-neutral-300 p-6 text-center text-sm text-neutral-600">
          No published benchmark cohorts yet. Publish a cohort with at least{" "}
          {kAnonymityMin} rooms below.
        </div>
      )}

      {cohorts.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-neutral-200 text-neutral-600">
                <th className="py-2 pr-3 font-medium">Cohort</th>
                <th className="py-2 pr-3 font-medium">Stage / Sector</th>
                <th className="py-2 pr-3 font-medium">k</th>
                <th className="py-2 pr-3 font-medium">Median Dwell</th>
                <th className="py-2 pr-3 font-medium">P75 Dwell</th>
                <th className="py-2 pr-3 font-medium">Close Rate</th>
                <th className="py-2 pr-3 font-medium">Delta vs R38</th>
                <th className="py-2 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {cohorts.map((cohort) => {
                const dwellDelta =
                  cohort.benchmarkMetricsJson?.dwellDeltaVsClosedSeconds ?? 0;
                return (
                  <tr
                    key={cohort.id}
                    className="border-b border-neutral-100 text-neutral-800"
                  >
                    <td className="py-2.5 pr-3">
                      <div className="font-medium">{cohort.cohortName}</div>
                      <div className="font-mono text-xs text-neutral-500">
                        v{cohort.version} &middot;{" "}
                        {cohort.cohortDigestHex.slice(0, 10)}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3">
                      {cohort.fundingStage} / {cohort.sector}
                    </td>
                    <td className="py-2.5 pr-3">{cohort.sampleSizeK}</td>
                    <td className="py-2.5 pr-3">
                      {cohort.medianDwellSeconds}s
                    </td>
                    <td className="py-2.5 pr-3">{cohort.p75DwellSeconds}s</td>
                    <td className="py-2.5 pr-3">{cohort.closeRatePct}%</td>
                    <td className="py-2.5 pr-3">
                      {dwellDelta >= 0 ? `+${dwellDelta}s` : `${dwellDelta}s`}
                    </td>
                    <td className="space-x-2 py-2.5">
                      <button
                        type="button"
                        onClick={() => void handleCompare(cohort.id)}
                        className="rounded border border-blue-200 px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50"
                      >
                        Compare
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(cohort.id)}
                        className="rounded border border-red-200 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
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
      )}

      {comparison && (
        <div className="rounded-md border border-blue-200 bg-blue-50 p-4 text-sm text-blue-950">
          <div className="font-semibold">
            Comparison vs {comparison.cohortName} ({comparison.signal})
          </div>
          <p className="mt-1">
            Estimated dwell percentile:{" "}
            <strong>P{comparison.estimatedDwellPercentile}</strong> &middot;
            Delta vs cohort median:{" "}
            <strong>
              {comparison.dwellDeltaVsCohortMedianSeconds >= 0 ? "+" : ""}
              {comparison.dwellDeltaVsCohortMedianSeconds}s
            </strong>{" "}
            &middot; Delta vs R38 closed deals:{" "}
            <strong>
              {comparison.dwellDeltaVsClosedDealsSeconds >= 0 ? "+" : ""}
              {comparison.dwellDeltaVsClosedDealsSeconds}s
            </strong>
          </p>
        </div>
      )}

      <div className="grid gap-4 rounded-md border border-neutral-200 bg-neutral-50 p-4 md:grid-cols-2">
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-neutral-900">
            Room Comparison Inputs
          </h3>
          <div className="flex gap-2">
            <input
              type="number"
              min={1}
              aria-label="Room median dwell seconds"
              value={roomDwellInput}
              onChange={(e) => setRoomDwellInput(e.target.value)}
              className="w-full rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-sm"
              placeholder="Dwell (s)"
            />
            <input
              type="number"
              min={1}
              aria-label="Room slide count"
              value={roomSlidesInput}
              onChange={(e) => setRoomSlidesInput(e.target.value)}
              className="w-full rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-sm"
              placeholder="Slides"
            />
          </div>
        </div>

        <form onSubmit={handlePublish} className="space-y-2">
          <h3 className="text-sm font-semibold text-neutral-900">
            Publish Stratified Cohort
          </h3>
          <input
            type="text"
            required
            placeholder="Cohort name"
            value={formName}
            onChange={(e) => setFormName(e.target.value)}
            className="w-full rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-sm"
          />
          <div className="grid grid-cols-2 gap-2">
            <select
              value={formStage}
              onChange={(e) => setFormStage(e.target.value as FundingStage)}
              className="rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-sm"
            >
              {FUNDING_STAGES.map((stage) => (
                <option key={stage} value={stage}>
                  {stage}
                </option>
              ))}
            </select>
            <input
              type="text"
              required
              placeholder="Sector"
              value={formSector}
              onChange={(e) => setFormSector(e.target.value)}
              className="rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-sm"
            />
            <input
              type="number"
              min={1}
              required
              placeholder="Sample size k"
              value={formSampleSizeK}
              onChange={(e) => setFormSampleSizeK(e.target.value)}
              className="rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-sm"
            />
            <input
              type="number"
              min={1}
              required
              placeholder="Median slides"
              value={formSlides}
              onChange={(e) => setFormSlides(e.target.value)}
              className="rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-sm"
            />
            <input
              type="number"
              min={1}
              required
              placeholder="Median dwell (s)"
              value={formMedianDwell}
              onChange={(e) => setFormMedianDwell(e.target.value)}
              className="rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-sm"
            />
            <input
              type="number"
              min={1}
              required
              placeholder="P75 dwell (s)"
              value={formP75Dwell}
              onChange={(e) => setFormP75Dwell(e.target.value)}
              className="rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-sm"
            />
          </div>
          <div className="flex items-center gap-2">
            <input
              type="number"
              min={0}
              max={100}
              step="0.1"
              required
              placeholder="Close rate %"
              value={formCloseRate}
              onChange={(e) => setFormCloseRate(e.target.value)}
              className="w-32 rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-sm"
            />
            <button
              type="submit"
              disabled={submitting}
              className="rounded-md bg-neutral-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50"
            >
              {submitting ? "Publishing..." : "Publish Cohort"}
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}
