"use client";

import React, { useCallback, useEffect, useState } from "react";

export interface CleanroomStreamItem {
  id: string;
  teamId: string;
  idempotencyKey: string;
  dataroomId: string;
  codec: string;
  frameLatencyMs: number;
  zeroClientCache: boolean;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson?: {
    bandwidthKbps?: number;
    slaMet?: boolean;
    adaptiveFallbackApplied?: boolean;
    fallbackReason?: string;
    tileSizePx?: number;
    notes?: string;
  };
  createdAt: string;
  updatedAt: string;
}

type PanelState = "loading" | "empty" | "error" | "degraded" | "ready";

const API_ENDPOINT = "/api/v2/docusend_papermaker/cleanroom-browser-stream";

export function CleanroomBrowserStreamPanel({ teamId }: { teamId: string }) {
  const [streams, setStreams] = useState<CleanroomStreamItem[]>([]);
  const [panelState, setPanelState] = useState<PanelState>("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [dataroomId, setDataroomId] = useState("");
  const [codec, setCodec] = useState<"AV1" | "WEBP_TILE">("AV1");
  const [frameLatencyMs, setFrameLatencyMs] = useState("45");
  const [bandwidthKbps, setBandwidthKbps] = useState("8000");

  const deriveState = useCallback(
    (items: CleanroomStreamItem[]): PanelState => {
      if (items.length === 0) return "empty";
      const hasDegraded = items.some(
        (item) =>
          item.status === "DEGRADED" ||
          item.status === "THROTTLED" ||
          item.frameLatencyMs >= 80 ||
          Boolean(item.payloadJson?.adaptiveFallbackApplied),
      );
      return hasDegraded ? "degraded" : "ready";
    },
    [],
  );

  const loadStreams = useCallback(async () => {
    if (!teamId.trim()) {
      setErrorMessage("A valid teamId is required.");
      setPanelState("error");
      return;
    }

    setPanelState("loading");
    setErrorMessage(null);

    try {
      const response = await fetch(
        `${API_ENDPOINT}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          credentials: "include",
          cache: "no-store",
          headers: { accept: "application/json" },
        },
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setErrorMessage(
          typeof data?.error === "string"
            ? data.error
            : `Failed to load streams (HTTP ${response.status}).`,
        );
        setPanelState("error");
        return;
      }

      const list = Array.isArray(data?.streams)
        ? (data.streams as CleanroomStreamItem[])
        : [];
      setStreams(list);
      setPanelState(deriveState(list));
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Network error loading streams.",
      );
      setPanelState("error");
    }
  }, [deriveState, teamId]);

  useEffect(() => {
    void loadStreams();
  }, [loadStreams]);

  async function handleCreateStream(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dataroomId.trim()) {
      setErrorMessage("Dataroom ID is required.");
      setPanelState("error");
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const idempotencyKey =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? `stream-${crypto.randomUUID()}`
          : `stream-${Date.now()}`;

      const response = await fetch(API_ENDPOINT, {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          idempotencyKey,
          dataroomId: dataroomId.trim(),
          codec,
          frameLatencyMs: Number(frameLatencyMs) || 45,
          bandwidthKbps: Number(bandwidthKbps) || 8000,
          zeroClientCache: true,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setErrorMessage(
          typeof data?.error === "string"
            ? data.error
            : `Failed to create stream (HTTP ${response.status}).`,
        );
        setPanelState("error");
        return;
      }

      const created = data?.stream as CleanroomStreamItem | undefined;
      if (created) {
        setStreams((prev) => {
          const next = [created, ...prev.filter((s) => s.id !== created.id)];
          setPanelState(deriveState(next));
          return next;
        });
      } else {
        await loadStreams();
      }
      setDataroomId("");
      setSuccessMessage(
        data?.idempotentReplay
          ? "Existing clean-room stream returned (idempotent replay)."
          : "Clean-room stream started with zero client cache enforced.",
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to create stream.",
      );
      setPanelState("error");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleUpdateStatus(
    item: CleanroomStreamItem,
    nextStatus: "STREAMING" | "THROTTLED" | "TERMINATED",
  ) {
    setSubmitting(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const response = await fetch(API_ENDPOINT, {
        method: "PATCH",
        credentials: "include",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          id: item.id,
          expectedVersion: item.version,
          status: nextStatus,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setErrorMessage(
          typeof data?.error === "string"
            ? data.error
            : `Failed to update stream (HTTP ${response.status}).`,
        );
        setPanelState("error");
        return;
      }

      const updated = data?.stream as CleanroomStreamItem | undefined;
      if (updated) {
        setStreams((prev) => {
          const next = prev.map((s) => (s.id === updated.id ? updated : s));
          setPanelState(deriveState(next));
          return next;
        });
      }
      setSuccessMessage(`Stream status updated to ${nextStatus}.`);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to update stream status.",
      );
      setPanelState("error");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeleteStream(item: CleanroomStreamItem) {
    setSubmitting(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const response = await fetch(
        `${API_ENDPOINT}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(item.id)}`,
        {
          method: "DELETE",
          credentials: "include",
          cache: "no-store",
          headers: { accept: "application/json" },
        },
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setErrorMessage(
          typeof data?.error === "string"
            ? data.error
            : `Failed to delete stream (HTTP ${response.status}).`,
        );
        setPanelState("error");
        return;
      }

      setStreams((prev) => {
        const next = prev.filter((s) => s.id !== item.id);
        setPanelState(deriveState(next));
        return next;
      });
      setSuccessMessage("Clean-room stream deleted.");
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to delete stream.",
      );
      setPanelState("error");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section
      aria-label="Ephemeral Clean-Room Browser Streaming"
      className="space-y-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm"
    >
      <header className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Ephemeral Clean-Room Browser Streaming (R35-F53)
          </h2>
          <p className="text-xs text-slate-600">
            Pixel-streamed zero-trust viewing with &lt;80ms latency SLA and
            strict zero client cache.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadStreams()}
          disabled={submitting}
          className="rounded border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Refresh
        </button>
      </header>

      <form
        onSubmit={handleCreateStream}
        className="grid grid-cols-1 gap-2 rounded border border-slate-100 bg-slate-50 p-3 sm:grid-cols-5"
      >
        <input
          type="text"
          value={dataroomId}
          onChange={(e) => setDataroomId(e.target.value)}
          placeholder="Dataroom ID"
          aria-label="Dataroom ID"
          required
          className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
        />
        <select
          value={codec}
          onChange={(e) => setCodec(e.target.value as "AV1" | "WEBP_TILE")}
          aria-label="Codec"
          className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
        >
          <option value="AV1">AV1</option>
          <option value="WEBP_TILE">WebP Tile</option>
        </select>
        <input
          type="number"
          min={1}
          max={10000}
          value={frameLatencyMs}
          onChange={(e) => setFrameLatencyMs(e.target.value)}
          placeholder="Latency (ms)"
          aria-label="Frame latency (ms)"
          className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
        />
        <input
          type="number"
          min={64}
          max={1000000}
          value={bandwidthKbps}
          onChange={(e) => setBandwidthKbps(e.target.value)}
          placeholder="Bandwidth (kbps)"
          aria-label="Bandwidth (kbps)"
          className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
        />
        <button
          type="submit"
          disabled={submitting}
          className="rounded bg-slate-900 px-3 py-1 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {submitting ? "Working..." : "Start Stream"}
        </button>
      </form>

      {errorMessage && (
        <div
          role="alert"
          className="rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800"
        >
          {errorMessage}
        </div>
      )}

      {successMessage && (
        <div
          role="status"
          className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800"
        >
          {successMessage}
        </div>
      )}

      {panelState === "degraded" && (
        <div
          role="status"
          className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800"
        >
          Degraded stream telemetry detected: one or more sessions exceed the
          80ms frame latency SLA or are using adaptive WebP tile fallback.
        </div>
      )}

      {panelState === "loading" && (
        <p className="text-xs text-slate-500">Loading clean-room streams...</p>
      )}

      {panelState === "empty" && (
        <p className="text-xs text-slate-500">
          No active clean-room browser streams for this team.
        </p>
      )}

      {streams.length > 0 && (
        <ul className="divide-y divide-slate-200 rounded border border-slate-200">
          {streams.map((item) => (
            <li
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-2 p-3 text-xs"
            >
              <div className="space-y-0.5">
                <div className="font-medium text-slate-900">
                  {item.dataroomId} · {item.codec} · {item.status} (v
                  {item.version})
                </div>
                <div className="text-slate-600">
                  Latency: {item.frameLatencyMs}ms · Zero Cache:{" "}
                  {item.zeroClientCache ? "ENFORCED" : "DISABLED"}
                  {item.payloadJson?.adaptiveFallbackApplied
                    ? " · Adaptive WebP fallback active"
                    : ""}
                </div>
              </div>
              <div className="flex items-center gap-1">
                {item.status !== "THROTTLED" &&
                  item.status !== "TERMINATED" && (
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleUpdateStatus(item, "THROTTLED")}
                      className="rounded border border-amber-300 px-2 py-1 text-amber-800 hover:bg-amber-50 disabled:opacity-50"
                    >
                      Throttle
                    </button>
                  )}
                {item.status !== "TERMINATED" && (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleUpdateStatus(item, "TERMINATED")}
                    className="rounded border border-slate-300 px-2 py-1 text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    Terminate
                  </button>
                )}
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleDeleteStream(item)}
                  className="rounded border border-red-300 px-2 py-1 text-red-700 hover:bg-red-50 disabled:opacity-50"
                >
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
