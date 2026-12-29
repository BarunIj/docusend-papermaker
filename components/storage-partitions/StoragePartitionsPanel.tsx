"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";

import {
  STORAGE_PARTITION_STATUSES,
  STORAGE_PARTITION_TIERS,
  type StoragePartitionRecord,
  type StoragePartitionStatus,
  type StoragePartitionTier,
} from "@/lib/storage-partitions/types";

export interface StoragePartitionsPanelProps {
  teamId: string;
}

type PanelState = "loading" | "empty" | "error" | "degraded" | "success";

interface CreateFormState {
  partitionKey: string;
  storageTier: StoragePartitionTier;
  rangeStart: string;
  rangeEnd: string;
  rowCount: string;
  sizeBytes: string;
  backupChecksum: string;
  idempotencyKey: string;
}

const API_ENDPOINT = "/api/v2/docusend_papermaker/storage-partitions";

function createDefaultForm(): CreateFormState {
  return {
    partitionKey: "events_2026_12",
    storageTier: "HOT",
    rangeStart: "2026-12-01",
    rangeEnd: "2026-12-31",
    rowCount: "0",
    sizeBytes: "0",
    backupChecksum: "",
    idempotencyKey: `sp-${Date.now().toString(36)}`,
  };
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

function statusBadgeClasses(status: StoragePartitionStatus): string {
  switch (status) {
    case "ACTIVE":
      return "bg-emerald-100 text-emerald-800 border-emerald-200";
    case "ARCHIVED":
      return "bg-slate-100 text-slate-800 border-slate-200";
    case "RESTORING":
      return "bg-sky-100 text-sky-800 border-sky-200";
    case "DEGRADED":
      return "bg-amber-100 text-amber-900 border-amber-300";
  }
}

export function StoragePartitionsPanel({
  teamId,
}: StoragePartitionsPanelProps) {
  const [items, setItems] = useState<StoragePartitionRecord[]>([]);
  const [panelState, setPanelState] = useState<PanelState>("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [degradedReason, setDegradedReason] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [busyRowId, setBusyRowId] = useState<string | null>(null);
  const [form, setForm] = useState<CreateFormState>(() => createDefaultForm());

  const loadPartitions = useCallback(async () => {
    setPanelState("loading");
    setErrorMessage(null);
    setDegradedReason(null);

    try {
      const url = `${API_ENDPOINT}?teamId=${encodeURIComponent(teamId)}`;
      const response = await fetch(url, {
        method: "GET",
        credentials: "include",
        cache: "no-store",
      });

      const payload = (await response.json().catch(() => ({}))) as {
        items?: StoragePartitionRecord[];
        error?: string;
        message?: string;
      };

      if (response.status === 503) {
        setDegradedReason(
          payload.message ??
            "Storage partition backend is currently in a degraded circuit-open state.",
        );
        setPanelState("degraded");
        return;
      }

      if (!response.ok) {
        setErrorMessage(
          payload.message ??
            `Failed to load storage partitions (HTTP ${response.status}).`,
        );
        setPanelState("error");
        return;
      }

      const nextItems = Array.isArray(payload.items) ? payload.items : [];
      setItems(nextItems);

      if (nextItems.length === 0) {
        setPanelState("empty");
      } else if (nextItems.some((item) => item.status === "DEGRADED")) {
        setDegradedReason(
          "One or more storage partitions are reporting DEGRADED backup health.",
        );
        setPanelState("degraded");
      } else {
        setPanelState("success");
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Network error while loading storage partitions.",
      );
      setPanelState("error");
    }
  }, [teamId]);

  useEffect(() => {
    void loadPartitions();
  }, [loadPartitions]);

  const degradedCount = useMemo(
    () => items.filter((item) => item.status === "DEGRADED").length,
    [items],
  );

  async function handleCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setErrorMessage(null);

    try {
      const response = await fetch(API_ENDPOINT, {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          teamId,
          idempotencyKey: form.idempotencyKey.trim(),
          partitionKey: form.partitionKey.trim(),
          storageTier: form.storageTier,
          rangeStart: form.rangeStart.trim(),
          rangeEnd: form.rangeEnd.trim(),
          rowCount: Number(form.rowCount) || 0,
          sizeBytes: Number(form.sizeBytes) || 0,
          backupChecksum: form.backupChecksum.trim(),
          status: "ACTIVE",
          payloadJson: {},
        }),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        message?: string;
      };

      if (!response.ok) {
        setErrorMessage(
          payload.message ??
            `Failed to register partition (HTTP ${response.status}).`,
        );
        if (response.status === 503) {
          setDegradedReason(
            payload.message ?? "Storage partition service is degraded.",
          );
          setPanelState("degraded");
        }
        return;
      }

      setForm(createDefaultForm());
      await loadPartitions();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to register partition.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleStatusUpdate(
    record: StoragePartitionRecord,
    nextStatus: StoragePartitionStatus,
  ) {
    if (record.status === nextStatus) return;
    setBusyRowId(record.id);
    setErrorMessage(null);

    try {
      const response = await fetch(API_ENDPOINT, {
        method: "PATCH",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          teamId,
          id: record.id,
          expectedVersion: record.version,
          status: nextStatus,
        }),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        message?: string;
      };

      if (!response.ok) {
        setErrorMessage(
          payload.message ??
            `Failed to update partition status (HTTP ${response.status}).`,
        );
        return;
      }

      await loadPartitions();
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Network error while updating partition.",
      );
    } finally {
      setBusyRowId(null);
    }
  }

  async function handleDelete(record: StoragePartitionRecord) {
    setBusyRowId(record.id);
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
      });

      const payload = (await response.json().catch(() => ({}))) as {
        message?: string;
      };

      if (!response.ok) {
        setErrorMessage(
          payload.message ??
            `Failed to delete partition (HTTP ${response.status}).`,
        );
        return;
      }

      await loadPartitions();
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Network error while deleting partition.",
      );
    } finally {
      setBusyRowId(null);
    }
  }

  return (
    <section
      aria-label="Postgres and Object-Store Partitioning and Backup Catalog"
      className="space-y-6 rounded-xl border border-slate-200 bg-white p-6 shadow-sm"
      data-panel-state={panelState}
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Storage Partitions &amp; Backup Catalog
          </h2>
          <p className="text-sm text-slate-600">
            Manage Postgres range partitions, object-store tiering, and SHA-256
            verified backup manifests for team{" "}
            <span className="font-mono text-slate-800">{teamId}</span>.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadPartitions()}
          disabled={panelState === "loading"}
          className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          {panelState === "loading" ? "Refreshing..." : "Refresh"}
        </button>
      </header>

      {panelState === "degraded" && (
        <div
          role="status"
          className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          <strong>Degraded State:</strong>{" "}
          {degradedReason ??
            `${degradedCount} partition(s) require backup verification attention.`}
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={() => void loadPartitions()}
            className="rounded border border-red-300 bg-white px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
          >
            Retry
          </button>
        </div>
      )}

      <form
        onSubmit={(event) => void handleCreate(event)}
        className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 md:grid-cols-4"
      >
        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700">
          Partition Key
          <input
            type="text"
            required
            value={form.partitionKey}
            onChange={(e) =>
              setForm((prev) => ({ ...prev, partitionKey: e.target.value }))
            }
            placeholder="events_2026_12"
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
          />
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700">
          Storage Tier
          <select
            value={form.storageTier}
            onChange={(e) =>
              setForm((prev) => ({
                ...prev,
                storageTier: e.target.value as StoragePartitionTier,
              }))
            }
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
          >
            {STORAGE_PARTITION_TIERS.map((tier) => (
              <option key={tier} value={tier}>
                {tier}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700">
          Range Start
          <input
            type="text"
            required
            value={form.rangeStart}
            onChange={(e) =>
              setForm((prev) => ({ ...prev, rangeStart: e.target.value }))
            }
            placeholder="2026-12-01"
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
          />
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700">
          Range End
          <input
            type="text"
            required
            value={form.rangeEnd}
            onChange={(e) =>
              setForm((prev) => ({ ...prev, rangeEnd: e.target.value }))
            }
            placeholder="2026-12-31"
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
          />
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700">
          Row Count
          <input
            type="number"
            min={0}
            value={form.rowCount}
            onChange={(e) =>
              setForm((prev) => ({ ...prev, rowCount: e.target.value }))
            }
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
          />
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700">
          Size (Bytes)
          <input
            type="number"
            min={0}
            value={form.sizeBytes}
            onChange={(e) =>
              setForm((prev) => ({ ...prev, sizeBytes: e.target.value }))
            }
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
          />
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700 md:col-span-2">
          Backup SHA-256 Checksum (64 hex chars)
          <input
            type="text"
            required
            pattern="[a-fA-F0-9]{64}"
            value={form.backupChecksum}
            onChange={(e) =>
              setForm((prev) => ({ ...prev, backupChecksum: e.target.value }))
            }
            placeholder="64-character SHA-256 hex digest"
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900"
          />
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700 md:col-span-3">
          Idempotency Key
          <input
            type="text"
            required
            value={form.idempotencyKey}
            onChange={(e) =>
              setForm((prev) => ({ ...prev, idempotencyKey: e.target.value }))
            }
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900"
          />
        </label>

        <div className="flex items-end">
          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-md bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? "Registering..." : "Register Partition"}
          </button>
        </div>
      </form>

      {panelState === "loading" && items.length === 0 ? (
        <div
          role="status"
          className="rounded-lg border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500"
        >
          Loading storage partition catalog...
        </div>
      ) : panelState === "empty" && items.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 p-8 text-center text-sm text-slate-600">
          No storage partitions registered yet. Use the form above to catalog a
          Postgres or object-store backup partition.
        </div>
      ) : items.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
            <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-600">
              <tr>
                <th className="px-3 py-2">Partition</th>
                <th className="px-3 py-2">Tier</th>
                <th className="px-3 py-2">Range</th>
                <th className="px-3 py-2">Rows / Size</th>
                <th className="px-3 py-2">Backup SHA-256</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Ver</th>
                <th className="px-3 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((record) => {
                const isBusy = busyRowId === record.id;
                return (
                  <tr key={record.id} className="hover:bg-slate-50/70">
                    <td className="px-3 py-2.5 font-mono text-xs font-medium text-slate-900">
                      {record.partitionKey}
                    </td>
                    <td className="px-3 py-2.5 text-xs text-slate-700">
                      {record.storageTier}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs text-slate-600">
                      {record.rangeStart} &rarr; {record.rangeEnd}
                    </td>
                    <td className="px-3 py-2.5 text-xs text-slate-700">
                      {record.rowCount.toLocaleString()} rows &middot;{" "}
                      {formatBytes(record.sizeBytes)}
                    </td>
                    <td
                      className="px-3 py-2.5 font-mono text-xs text-slate-600"
                      title={record.backupChecksum}
                    >
                      {record.backupChecksum.slice(0, 12)}...
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${statusBadgeClasses(record.status)}`}
                      >
                        {record.status}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs text-slate-600">
                      v{record.version}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <div className="inline-flex items-center gap-2">
                        <select
                          aria-label={`Update status for ${record.partitionKey}`}
                          disabled={isBusy}
                          value={record.status}
                          onChange={(e) =>
                            void handleStatusUpdate(
                              record,
                              e.target.value as StoragePartitionStatus,
                            )
                          }
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800 disabled:opacity-50"
                        >
                          {STORAGE_PARTITION_STATUSES.map((status) => (
                            <option key={status} value={status}>
                              {status}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDelete(record)}
                          className="rounded border border-red-200 bg-white px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

export default StoragePartitionsPanel;
