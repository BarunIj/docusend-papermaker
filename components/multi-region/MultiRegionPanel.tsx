"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";

import {
  GLOBAL_TTFB_P95_SLA_MS,
  MULTI_REGION_FEATURE_ID,
  REGIONAL_SHARD_STATUSES,
  SUPPORTED_REGIONS,
  type RegionalShardStatus,
  type SupportedRegion,
} from "@/lib/multi-region/types";

interface ShardListItem {
  id: string;
  teamId: string;
  idempotencyKey: string;
  homeRegion: string;
  replicaRegions: string[];
  ttfbP95Ms: number;
  status: RegionalShardStatus;
  version: number;
  auditChecksum: string;
  createdAt: string;
  updatedAt: string;
}

type PanelState = "loading" | "empty" | "error" | "degraded" | "success";

const API_BASE = "/api/v2/docusend_papermaker/multi-region";

export function MultiRegionPanel({ teamId }: { teamId: string }) {
  const [shards, setShards] = useState<ShardListItem[]>([]);
  const [panelState, setPanelState] = useState<PanelState>("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [homeRegion, setHomeRegion] = useState<SupportedRegion>("us-east-1");
  const [replicaRegions, setReplicaRegions] = useState<SupportedRegion[]>([
    "eu-west-1",
    "ap-southeast-1",
  ]);
  const [ttfbP95Ms, setTtfbP95Ms] = useState<number>(48);
  const [status, setStatus] = useState<RegionalShardStatus>("ACTIVE_ACTIVE");

  const loadShards = useCallback(async () => {
    setPanelState("loading");
    setErrorMessage(null);
    try {
      const params = new URLSearchParams({ teamId });
      const response = await fetch(`${API_BASE}?${params.toString()}`, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });
      const data = (await response.json()) as {
        shards?: ShardListItem[];
        degraded?: boolean;
        error?: { message?: string };
      };
      if (!response.ok) {
        setErrorMessage(
          data.error?.message ?? `Failed to load shards (${response.status}).`,
        );
        setPanelState("error");
        return;
      }
      const nextShards = data.shards ?? [];
      setShards(nextShards);
      if (nextShards.length === 0) {
        setPanelState("empty");
      } else if (
        data.degraded ||
        nextShards.some(
          (item) =>
            item.status === "DEGRADED" ||
            item.ttfbP95Ms >= GLOBAL_TTFB_P95_SLA_MS,
        )
      ) {
        setPanelState("degraded");
      } else {
        setPanelState("success");
      }
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Network error while loading regional shards.",
      );
      setPanelState("error");
    }
  }, [teamId]);

  useEffect(() => {
    void loadShards();
  }, [loadShards]);

  function toggleReplica(region: SupportedRegion) {
    setReplicaRegions((current) =>
      current.includes(region)
        ? current.filter((item) => item !== region)
        : [...current, region],
    );
  }

  async function handleCreateShard(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setErrorMessage(null);
    setFeedbackMessage(null);
    try {
      const filteredReplicas = replicaRegions.filter((r) => r !== homeRegion);
      const idempotencyKey = `shard-${teamId}-${homeRegion}-${Date.now()}`;
      const response = await fetch(API_BASE, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          teamId,
          idempotencyKey,
          homeRegion,
          replicaRegions: filteredReplicas,
          ttfbP95Ms: Number(ttfbP95Ms),
          status,
          payloadJson: { source: "multi-region-panel" },
        }),
      });
      const data = (await response.json()) as {
        shard?: ShardListItem;
        error?: { message?: string };
      };
      if (!response.ok) {
        setErrorMessage(
          data.error?.message ?? `Failed to create shard (${response.status}).`,
        );
        return;
      }
      setFeedbackMessage(
        `Created shard in ${data.shard?.homeRegion ?? homeRegion}.`,
      );
      await loadShards();
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Network error while creating shard.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleUpdateStatus(
    shard: ShardListItem,
    nextStatus: RegionalShardStatus,
  ) {
    setSubmitting(true);
    setErrorMessage(null);
    setFeedbackMessage(null);
    try {
      const response = await fetch(API_BASE, {
        method: "PATCH",
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          id: shard.id,
          teamId,
          expectedVersion: shard.version,
          status: nextStatus,
        }),
      });
      const data = (await response.json()) as {
        error?: { message?: string };
      };
      if (!response.ok) {
        setErrorMessage(
          data.error?.message ??
            `Failed to update shard status (${response.status}).`,
        );
        return;
      }
      setFeedbackMessage(`Updated shard ${shard.id} to status ${nextStatus}.`);
      await loadShards();
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Network error while updating shard.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeleteShard(shard: ShardListItem) {
    setSubmitting(true);
    setErrorMessage(null);
    setFeedbackMessage(null);
    try {
      const params = new URLSearchParams({
        id: shard.id,
        teamId,
        expectedVersion: String(shard.version),
      });
      const response = await fetch(`${API_BASE}?${params.toString()}`, {
        method: "DELETE",
        credentials: "same-origin",
        cache: "no-store",
      });
      const data = (await response.json()) as {
        error?: { message?: string };
      };
      if (!response.ok) {
        setErrorMessage(
          data.error?.message ?? `Failed to delete shard (${response.status}).`,
        );
        return;
      }
      setFeedbackMessage(`Deleted shard ${shard.id}.`);
      await loadShards();
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Network error while deleting shard.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section
      className="space-y-6 rounded-lg border border-slate-200 bg-white p-6 shadow-sm"
      data-feature-id={MULTI_REGION_FEATURE_ID}
      data-panel-state={panelState}
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Active-Active Multi-Region Geo-Replication
          </h2>
          <p className="text-sm text-slate-600">
            Global P95 TTFB SLA target: &lt; {GLOBAL_TTFB_P95_SLA_MS}ms (
            {MULTI_REGION_FEATURE_ID})
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadShards()}
          disabled={panelState === "loading" || submitting}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Refresh
        </button>
      </header>

      {panelState === "degraded" && (
        <div
          role="status"
          className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          Degraded replication detected: one or more shards are in{" "}
          <strong>DEGRADED</strong> status or exceed the{" "}
          {GLOBAL_TTFB_P95_SLA_MS}
          ms P95 TTFB SLA.
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="rounded-md border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {errorMessage}
        </div>
      )}

      {feedbackMessage && (
        <div
          role="status"
          className="rounded-md border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
        >
          {feedbackMessage}
        </div>
      )}

      <form
        onSubmit={(event) => void handleCreateShard(event)}
        className="space-y-4 rounded-md border border-slate-200 bg-slate-50 p-4"
      >
        <h3 className="text-sm font-semibold text-slate-900">
          Provision Regional Shard
        </h3>
        <div className="grid gap-4 sm:grid-cols-3">
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-slate-700">
              Home Region
            </span>
            <select
              value={homeRegion}
              onChange={(event) =>
                setHomeRegion(event.target.value as SupportedRegion)
              }
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
            >
              {SUPPORTED_REGIONS.map((region) => (
                <option key={region} value={region}>
                  {region}
                </option>
              ))}
            </select>
          </label>

          <label className="block text-sm">
            <span className="mb-1 block font-medium text-slate-700">
              P95 TTFB (ms)
            </span>
            <input
              type="number"
              min={1}
              max={10000}
              value={ttfbP95Ms}
              onChange={(event) => setTtfbP95Ms(Number(event.target.value))}
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
            />
          </label>

          <label className="block text-sm">
            <span className="mb-1 block font-medium text-slate-700">
              Initial Status
            </span>
            <select
              value={status}
              onChange={(event) =>
                setStatus(event.target.value as RegionalShardStatus)
              }
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
            >
              {REGIONAL_SHARD_STATUSES.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </label>
        </div>

        <fieldset>
          <legend className="mb-1 text-sm font-medium text-slate-700">
            Replica Regions
          </legend>
          <div className="flex flex-wrap gap-3">
            {SUPPORTED_REGIONS.filter((region) => region !== homeRegion).map(
              (region) => (
                <label
                  key={region}
                  className="inline-flex items-center gap-1.5 text-sm text-slate-700"
                >
                  <input
                    type="checkbox"
                    checked={replicaRegions.includes(region)}
                    onChange={() => toggleReplica(region)}
                  />
                  {region}
                </label>
              ),
            )}
          </div>
        </fieldset>

        <button
          type="submit"
          disabled={submitting}
          className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {submitting ? "Saving..." : "Create Shard"}
        </button>
      </form>

      {panelState === "loading" && (
        <p className="text-sm text-slate-600">Loading regional shards...</p>
      )}

      {panelState === "empty" && (
        <div className="rounded-md border border-dashed border-slate-300 p-6 text-center text-sm text-slate-600">
          No regional shards configured for this team yet.
        </div>
      )}

      {panelState === "error" && shards.length === 0 && (
        <div className="rounded-md border border-dashed border-red-200 p-6 text-center text-sm text-red-700">
          Unable to load regional shard directory.
        </div>
      )}

      {shards.length > 0 && (
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead>
              <tr className="text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                <th className="py-2 pr-4">Home Region</th>
                <th className="py-2 pr-4">Replicas</th>
                <th className="py-2 pr-4">P95 TTFB</th>
                <th className="py-2 pr-4">Status</th>
                <th className="py-2 pr-4">Version</th>
                <th className="py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {shards.map((shard) => {
                const slaBreach = shard.ttfbP95Ms >= GLOBAL_TTFB_P95_SLA_MS;
                return (
                  <tr key={shard.id}>
                    <td className="py-3 pr-4 font-medium text-slate-900">
                      {shard.homeRegion}
                    </td>
                    <td className="py-3 pr-4 text-slate-700">
                      {shard.replicaRegions.join(", ")}
                    </td>
                    <td
                      className={`py-3 pr-4 font-medium ${
                        slaBreach ? "text-amber-700" : "text-emerald-700"
                      }`}
                    >
                      {shard.ttfbP95Ms}ms
                    </td>
                    <td className="py-3 pr-4">
                      <select
                        aria-label={`Status for shard ${shard.id}`}
                        value={shard.status}
                        disabled={submitting}
                        onChange={(event) =>
                          void handleUpdateStatus(
                            shard,
                            event.target.value as RegionalShardStatus,
                          )
                        }
                        className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs"
                      >
                        {REGIONAL_SHARD_STATUSES.map((item) => (
                          <option key={item} value={item}>
                            {item}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-3 pr-4 text-slate-600">
                      v{shard.version}
                    </td>
                    <td className="py-3 text-right">
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => void handleDeleteShard(shard)}
                        className="rounded-md border border-red-300 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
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
    </section>
  );
}
