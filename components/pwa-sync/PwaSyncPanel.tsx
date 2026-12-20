"use client";

import React, { useCallback, useEffect, useState } from "react";
import type {
  MobileSyncCursorRecord,
  PwaSyncStatus,
} from "@/lib/pwa-sync/types";

interface ApiErrorPayload {
  error?: {
    code?: string;
    message?: string;
  };
}

const API_BASE = "/api/v2/docusend_papermaker/pwa-sync";
const STATUS_OPTIONS: PwaSyncStatus[] = [
  "SYNCED",
  "QUEUED",
  "CONFLICT",
  "DEGRADED",
];

function statusBadgeClasses(status: PwaSyncStatus): string {
  switch (status) {
    case "SYNCED":
      return "bg-emerald-100 text-emerald-800 border-emerald-300";
    case "QUEUED":
      return "bg-amber-100 text-amber-800 border-amber-300";
    case "CONFLICT":
      return "bg-rose-100 text-rose-800 border-rose-300";
    case "DEGRADED":
      return "bg-orange-100 text-orange-800 border-orange-300";
  }
}

export function PwaSyncPanel({ teamId }: { teamId: string }) {
  const [cursors, setCursors] = useState<MobileSyncCursorRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const [deviceId, setDeviceId] = useState("mobile-web-01");
  const [cursorToken, setCursorToken] = useState("cur_init_001");
  const [pendingMutations, setPendingMutations] = useState(0);
  const [lighthouseScore, setLighthouseScore] = useState(97);
  const [pushSubscribed, setPushSubscribed] = useState(true);

  const loadCursors = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          credentials: "include",
          cache: "no-store",
        },
      );
      if (!response.ok) {
        const body = (await response
          .json()
          .catch(() => ({}))) as ApiErrorPayload;
        throw new Error(
          body.error?.message ??
            `Failed to load sync cursors (${response.status})`,
        );
      }
      const body = (await response.json()) as {
        data?: MobileSyncCursorRecord[];
      };
      setCursors(Array.isArray(body.data) ? body.data : []);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to load sync cursors.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadCursors();
  }, [loadCursors]);

  const hasDegraded = cursors.some(
    (item) => item.status === "DEGRADED" || item.lighthouseScore < 95,
  );

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    setSubmitting(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const idempotencyKey = `pwa-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const response = await fetch(API_BASE, {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          idempotencyKey,
          deviceId: deviceId.trim(),
          cursorToken: cursorToken.trim(),
          pendingMutations: Number(pendingMutations),
          lighthouseScore: Number(lighthouseScore),
          pushSubscribed,
          payloadJson: { source: "PwaSyncPanel" },
        }),
      });
      const body = (await response
        .json()
        .catch(() => ({}))) as ApiErrorPayload & {
        data?: MobileSyncCursorRecord;
      };
      if (!response.ok) {
        throw new Error(
          body.error?.message ?? `Failed to create cursor (${response.status})`,
        );
      }
      setSuccessMessage(
        `Registered sync cursor for ${body.data?.deviceId ?? deviceId}.`,
      );
      await loadCursors();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to create sync cursor.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdateStatus = async (
    cursor: MobileSyncCursorRecord,
    nextStatus: PwaSyncStatus,
  ) => {
    setSubmitting(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(API_BASE, {
        method: "PATCH",
        credentials: "include",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: cursor.id,
          teamId,
          expectedVersion: cursor.version,
          status: nextStatus,
          pendingMutations:
            nextStatus === "SYNCED" ? 0 : cursor.pendingMutations,
        }),
      });
      const body = (await response.json().catch(() => ({}))) as ApiErrorPayload;
      if (!response.ok) {
        throw new Error(
          body.error?.message ?? `Failed to update status (${response.status})`,
        );
      }
      setSuccessMessage(`Updated ${cursor.deviceId} to ${nextStatus}.`);
      await loadCursors();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to update cursor status.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (cursor: MobileSyncCursorRecord) => {
    setSubmitting(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(
        `${API_BASE}?id=${encodeURIComponent(cursor.id)}&teamId=${encodeURIComponent(teamId)}`,
        {
          method: "DELETE",
          credentials: "include",
          cache: "no-store",
        },
      );
      const body = (await response.json().catch(() => ({}))) as ApiErrorPayload;
      if (!response.ok) {
        throw new Error(
          body.error?.message ?? `Failed to delete cursor (${response.status})`,
        );
      }
      setSuccessMessage(`Deleted sync cursor for ${cursor.deviceId}.`);
      await loadCursors();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to delete sync cursor.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm space-y-5">
      <header className="flex items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Offline-First PWA Sync &amp; Push Alerts
          </h2>
          <p className="text-sm text-slate-600">
            Team: <span className="font-mono">{teamId}</span> · Lighthouse PWA
            SLA: &ge; 95
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadCursors()}
          disabled={loading || submitting}
          className="rounded border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Refresh
        </button>
      </header>

      {hasDegraded && (
        <div
          role="alert"
          className="rounded border border-orange-300 bg-orange-50 px-4 py-2 text-sm text-orange-900"
        >
          Degraded state detected: one or more devices are below the Lighthouse
          PWA 95 SLA threshold or marked DEGRADED.
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="rounded border border-rose-300 bg-rose-50 px-4 py-2 text-sm text-rose-800"
        >
          {errorMessage}
        </div>
      )}

      {successMessage && (
        <div
          role="status"
          className="rounded border border-emerald-300 bg-emerald-50 px-4 py-2 text-sm text-emerald-800"
        >
          {successMessage}
        </div>
      )}

      <form
        onSubmit={(e) => void handleCreate(e)}
        className="grid grid-cols-1 gap-3 rounded border border-slate-200 bg-slate-50 p-4 md:grid-cols-6"
      >
        <input
          type="text"
          value={deviceId}
          onChange={(e) => setDeviceId(e.target.value)}
          placeholder="Device ID"
          required
          className="rounded border border-slate-300 bg-white px-3 py-1.5 text-sm"
        />
        <input
          type="text"
          value={cursorToken}
          onChange={(e) => setCursorToken(e.target.value)}
          placeholder="Cursor Token"
          required
          className="rounded border border-slate-300 bg-white px-3 py-1.5 text-sm"
        />
        <input
          type="number"
          min={0}
          value={pendingMutations}
          onChange={(e) => setPendingMutations(Number(e.target.value))}
          placeholder="Pending"
          className="rounded border border-slate-300 bg-white px-3 py-1.5 text-sm"
        />
        <input
          type="number"
          min={0}
          max={100}
          value={lighthouseScore}
          onChange={(e) => setLighthouseScore(Number(e.target.value))}
          placeholder="Lighthouse"
          className="rounded border border-slate-300 bg-white px-3 py-1.5 text-sm"
        />
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input
            type="checkbox"
            checked={pushSubscribed}
            onChange={(e) => setPushSubscribed(e.target.checked)}
          />
          Push enabled
        </label>
        <button
          type="submit"
          disabled={submitting}
          className="rounded bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {submitting ? "Saving..." : "Register Cursor"}
        </button>
      </form>

      {loading ? (
        <div className="py-8 text-center text-sm text-slate-500">
          Loading mobile sync cursors...
        </div>
      ) : cursors.length === 0 ? (
        <div className="rounded border border-dashed border-slate-300 py-8 text-center text-sm text-slate-500">
          No sync cursors registered for this team yet.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                <th className="py-2 pr-3">Device</th>
                <th className="py-2 pr-3">Cursor</th>
                <th className="py-2 pr-3">Pending</th>
                <th className="py-2 pr-3">Push</th>
                <th className="py-2 pr-3">Lighthouse</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 pr-3">Ver</th>
                <th className="py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {cursors.map((cursor) => (
                <tr key={cursor.id} className="border-b border-slate-100">
                  <td className="py-2 pr-3 font-mono text-xs">
                    {cursor.deviceId}
                  </td>
                  <td className="py-2 pr-3 font-mono text-xs">
                    {cursor.cursorToken}
                  </td>
                  <td className="py-2 pr-3">{cursor.pendingMutations}</td>
                  <td className="py-2 pr-3">
                    {cursor.pushSubscribed ? "Yes" : "No"}
                  </td>
                  <td className="py-2 pr-3">{cursor.lighthouseScore}</td>
                  <td className="py-2 pr-3">
                    <span
                      className={`inline-block rounded border px-2 py-0.5 text-xs font-medium ${statusBadgeClasses(cursor.status)}`}
                    >
                      {cursor.status}
                    </span>
                  </td>
                  <td className="py-2 pr-3">v{cursor.version}</td>
                  <td className="py-2 text-right">
                    <div className="flex items-center justify-end gap-2">
                      <select
                        aria-label={`Update status for ${cursor.deviceId}`}
                        value={cursor.status}
                        disabled={submitting}
                        onChange={(e) =>
                          void handleUpdateStatus(
                            cursor,
                            e.target.value as PwaSyncStatus,
                          )
                        }
                        className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                      >
                        {STATUS_OPTIONS.map((status) => (
                          <option key={status} value={status}>
                            {status}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => void handleDelete(cursor)}
                        className="rounded border border-rose-300 px-2 py-1 text-xs text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                      >
                        Delete
                      </button>
                    </div>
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

export default PwaSyncPanel;
