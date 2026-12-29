"use client";

import React, { useCallback, useEffect, useState } from "react";

type DesktopSyncStatus =
  "SYNCED" | "PENDING_RECONCILE" | "CONFLICT" | "DEGRADED";

interface DesktopSyncItem {
  id: string;
  teamId: string;
  idempotencyKey: string;
  deviceId: string;
  lastSeq: number;
  pendingOpsJson: Array<{
    opId: string;
    seq: number;
    type: string;
    entityId: string;
  }>;
  airGappedMode: boolean;
  status: DesktopSyncStatus;
  version: number;
  auditChecksum: string;
  updatedAt: string;
}

const API_BASE = "/api/v2/docusend_papermaker/desktop-sync";

const STATUS_BADGE_CLASSES: Record<DesktopSyncStatus, string> = {
  SYNCED: "bg-emerald-100 text-emerald-800 border-emerald-200",
  PENDING_RECONCILE: "bg-amber-100 text-amber-800 border-amber-200",
  CONFLICT: "bg-rose-100 text-rose-800 border-rose-200",
  DEGRADED: "bg-slate-200 text-slate-800 border-slate-300",
};

export function DesktopSyncPanel({ teamId }: { teamId: string }) {
  const [items, setItems] = useState<DesktopSyncItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [degraded, setDegraded] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const [deviceId, setDeviceId] = useState("");
  const [lastSeq, setLastSeq] = useState(0);
  const [airGappedMode, setAirGappedMode] = useState(false);

  const fetchStates = useCallback(async () => {
    if (!teamId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    setDegraded(false);

    try {
      const params = new URLSearchParams({ teamId });
      const response = await fetch(`${API_BASE}?${params.toString()}`, {
        method: "GET",
        credentials: "include",
        cache: "no-store",
        headers: {
          accept: "application/json",
        },
      });

      if (response.status === 503 || response.status === 429) {
        setDegraded(true);
      }

      const body = await response.json().catch(() => null);
      if (!response.ok) {
        setError(
          body?.error?.message ??
            `Failed to load desktop sync states (HTTP ${response.status}).`,
        );
        return;
      }

      const fetchedItems: DesktopSyncItem[] = Array.isArray(body?.items)
        ? body.items
        : [];
      setItems(fetchedItems);
      if (fetchedItems.some((item) => item.status === "DEGRADED")) {
        setDegraded(true);
      }
    } catch (err) {
      setDegraded(true);
      setError(
        err instanceof Error
          ? err.message
          : "Network error while fetching desktop sync states.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void fetchStates();
  }, [fetchStates]);

  const handleCreate = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!deviceId.trim()) {
      setError("Device ID is required.");
      return;
    }

    setSubmitting(true);
    setError(null);
    setSuccessMessage(null);

    try {
      const idempotencyKey =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `${deviceId.trim()}-${Date.now()}`;

      const response = await fetch(API_BASE, {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          teamId,
          idempotencyKey,
          deviceId: deviceId.trim(),
          lastSeq: Number(lastSeq) || 0,
          pendingOps: [],
          airGappedMode,
          payload: { source: "desktop-sync-panel" },
        }),
      });

      const body = await response.json().catch(() => null);
      if (response.status === 503 || response.status === 429) {
        setDegraded(true);
      }
      if (!response.ok) {
        setError(
          body?.error?.message ??
            `Failed to register desktop sync state (HTTP ${response.status}).`,
        );
        return;
      }

      setDeviceId("");
      setLastSeq(0);
      setAirGappedMode(false);
      setSuccessMessage("Desktop sync state created successfully.");
      await fetchStates();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Network error while creating desktop sync state.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdateStatus = async (
    item: DesktopSyncItem,
    nextStatus: DesktopSyncStatus,
  ) => {
    setSubmitting(true);
    setError(null);
    setSuccessMessage(null);

    try {
      const response = await fetch(API_BASE, {
        method: "PATCH",
        credentials: "include",
        cache: "no-store",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          teamId,
          id: item.id,
          expectedVersion: item.version,
          status: nextStatus,
        }),
      });

      const body = await response.json().catch(() => null);
      if (response.status === 503 || response.status === 429) {
        setDegraded(true);
      }
      if (!response.ok) {
        setError(
          body?.error?.message ??
            `Failed to update status (HTTP ${response.status}).`,
        );
        return;
      }

      setSuccessMessage(`Device "${item.deviceId}" updated to ${nextStatus}.`);
      await fetchStates();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Network error while updating desktop sync state.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (item: DesktopSyncItem) => {
    setSubmitting(true);
    setError(null);
    setSuccessMessage(null);

    try {
      const params = new URLSearchParams({ teamId, id: item.id });
      const response = await fetch(`${API_BASE}?${params.toString()}`, {
        method: "DELETE",
        credentials: "include",
        cache: "no-store",
      });

      const body = await response.json().catch(() => null);
      if (!response.ok) {
        setError(
          body?.error?.message ??
            `Failed to delete desktop sync state (HTTP ${response.status}).`,
        );
        return;
      }

      setSuccessMessage(`Device "${item.deviceId}" removed.`);
      await fetchStates();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Network error while deleting desktop sync state.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section
      className="space-y-4 rounded-lg border border-slate-200 bg-white p-5 shadow-sm"
      aria-label="Desktop Encrypted Delta Sync"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Standalone Desktop Encrypted Delta Sync
          </h2>
          <p className="text-sm text-slate-600">
            Feature R35-F39 · Deterministic delta sequence reconciliation &amp;
            air-gapped offline queues
          </p>
        </div>
        <button
          type="button"
          onClick={() => void fetchStates()}
          disabled={loading || submitting}
          className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Refresh
        </button>
      </div>

      {degraded && (
        <div
          role="status"
          className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
        >
          Sync service is operating in a degraded state (offline/air-gapped or
          throttled). Retries will reconcile queued deltas automatically.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-md border border-rose-300 bg-rose-50 px-3 py-2 text-sm text-rose-900"
        >
          {error}
        </div>
      )}

      {successMessage && (
        <div
          role="status"
          className="rounded-md border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-900"
        >
          {successMessage}
        </div>
      )}

      <form
        onSubmit={(e) => void handleCreate(e)}
        className="grid grid-cols-1 gap-3 rounded-md border border-slate-200 bg-slate-50 p-4 sm:grid-cols-4 sm:items-end"
      >
        <div>
          <label
            htmlFor="desktop-sync-device-id"
            className="mb-1 block text-xs font-medium text-slate-700"
          >
            Device ID
          </label>
          <input
            id="desktop-sync-device-id"
            type="text"
            value={deviceId}
            onChange={(e) => setDeviceId(e.target.value)}
            placeholder="macbook-pro-01"
            className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-slate-500 focus:outline-none"
            required
          />
        </div>
        <div>
          <label
            htmlFor="desktop-sync-last-seq"
            className="mb-1 block text-xs font-medium text-slate-700"
          >
            Last Seq
          </label>
          <input
            id="desktop-sync-last-seq"
            type="number"
            min={0}
            value={lastSeq}
            onChange={(e) => setLastSeq(Number(e.target.value))}
            className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-slate-500 focus:outline-none"
          />
        </div>
        <label className="flex items-center gap-2 pb-1.5 text-sm text-slate-700">
          <input
            type="checkbox"
            checked={airGappedMode}
            onChange={(e) => setAirGappedMode(e.target.checked)}
            className="h-4 w-4 rounded border-slate-300"
          />
          Air-gapped mode
        </label>
        <button
          type="submit"
          disabled={submitting}
          className="rounded-md bg-slate-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {submitting ? "Saving..." : "Register Device"}
        </button>
      </form>

      {loading ? (
        <div className="py-8 text-center text-sm text-slate-500">
          Loading desktop sync states...
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-md border border-dashed border-slate-300 py-8 text-center text-sm text-slate-500">
          No desktop sync states registered for this team yet.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead>
              <tr className="text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                <th className="py-2 pr-4">Device</th>
                <th className="py-2 pr-4">Seq</th>
                <th className="py-2 pr-4">Pending</th>
                <th className="py-2 pr-4">Air-Gapped</th>
                <th className="py-2 pr-4">Status</th>
                <th className="py-2 pr-4">Version</th>
                <th className="py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((item) => (
                <tr key={item.id}>
                  <td className="py-2.5 pr-4 font-medium text-slate-900">
                    {item.deviceId}
                  </td>
                  <td className="py-2.5 pr-4 text-slate-700">{item.lastSeq}</td>
                  <td className="py-2.5 pr-4 text-slate-700">
                    {item.pendingOpsJson.length}
                  </td>
                  <td className="py-2.5 pr-4 text-slate-700">
                    {item.airGappedMode ? "Yes" : "No"}
                  </td>
                  <td className="py-2.5 pr-4">
                    <span
                      className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${STATUS_BADGE_CLASSES[item.status]}`}
                    >
                      {item.status}
                    </span>
                  </td>
                  <td className="py-2.5 pr-4 text-slate-700">
                    v{item.version}
                  </td>
                  <td className="space-x-2 py-2.5 text-right">
                    <select
                      aria-label={`Update status for ${item.deviceId}`}
                      value={item.status}
                      disabled={submitting}
                      onChange={(e) =>
                        void handleUpdateStatus(
                          item,
                          e.target.value as DesktopSyncStatus,
                        )
                      }
                      className="rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800"
                    >
                      <option value="SYNCED">SYNCED</option>
                      <option value="PENDING_RECONCILE">
                        PENDING_RECONCILE
                      </option>
                      <option value="CONFLICT">CONFLICT</option>
                      <option value="DEGRADED">DEGRADED</option>
                    </select>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleDelete(item)}
                      className="rounded border border-rose-200 bg-rose-50 px-2 py-1 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50"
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
