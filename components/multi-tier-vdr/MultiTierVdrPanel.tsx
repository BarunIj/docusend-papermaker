"use client";

import React, { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  type DegradedFallbackEnvelope,
  type VdrRoomRecord,
  type VdrTierLevel,
} from "@/lib/multi-tier-vdr/types";

export interface MultiTierVdrPanelProps {
  teamId: string;
  apiBasePath?: string;
}

const DEFAULT_API_PATH =
  "/api/v2/docusend_papermaker/multi-tier-virtual-data-rooms-vdr";

function isDegradedEnvelope(value: unknown): value is DegradedFallbackEnvelope {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    candidate.code === "OWN03_PROVIDER_UNAVAILABLE" &&
    candidate.degraded_fallback_used === true &&
    typeof candidate.correlation_id === "string"
  );
}

export function MultiTierVdrPanel({
  teamId,
  apiBasePath = DEFAULT_API_PATH,
}: MultiTierVdrPanelProps) {
  const [rooms, setRooms] = useState<VdrRoomRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [degradedBanner, setDegradedBanner] =
    useState<DegradedFallbackEnvelope | null>(null);

  const [newRoomName, setNewRoomName] = useState<string>("");
  const [newTierLevel, setNewTierLevel] = useState<VdrTierLevel>("TIER_1");
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [compactingRoomId, setCompactingRoomId] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const fetchRooms = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    setDegradedBanner(null);

    try {
      const response = await fetch(
        `${apiBasePath}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          cache: "no-store",
        },
      );
      const data: unknown = await response.json();

      if (response.status === 503 && isDegradedEnvelope(data)) {
        setDegradedBanner(data);
        setRooms([]);
        return;
      }

      if (!response.ok) {
        const errObj = data as { error?: string };
        setErrorMessage(
          errObj.error ?? `Failed to load VDR rooms (HTTP ${response.status}).`,
        );
        return;
      }

      const payload = data as { rooms?: VdrRoomRecord[] };
      setRooms(Array.isArray(payload.rooms) ? payload.rooms : []);
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Unable to reach Multi-Tier VDR service.",
      );
    } finally {
      setLoading(false);
    }
  }, [apiBasePath, teamId]);

  useEffect(() => {
    void fetchRooms();
  }, [fetchRooms]);

  const handleCreateRoom = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedName = newRoomName.trim();
    if (!trimmedName) {
      setErrorMessage("Room name is required.");
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);
    setDegradedBanner(null);
    setStatusNotice(null);

    const idempotencyKey = `vdr-ui-${teamId}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

    try {
      const response = await fetch(
        `${apiBasePath}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": idempotencyKey,
          },
          body: JSON.stringify({
            teamId,
            idempotencyKey,
            name: trimmedName,
            tierLevel: newTierLevel,
            payload: { initializedFrom: "panel" },
          }),
        },
      );

      const data: unknown = await response.json();

      if (response.status === 503 && isDegradedEnvelope(data)) {
        setDegradedBanner(data);
        return;
      }

      if (!response.ok) {
        const errObj = data as { error?: string };
        setErrorMessage(
          errObj.error ??
            `Failed to create VDR room (HTTP ${response.status}).`,
        );
        return;
      }

      setNewRoomName("");
      setStatusNotice(`Created ${newTierLevel} room "${trimmedName}".`);
      await fetchRooms();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to create VDR room.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleCompactRoom = async (roomId: string) => {
    setCompactingRoomId(roomId);
    setErrorMessage(null);
    setDegradedBanner(null);
    setStatusNotice(null);

    try {
      const response = await fetch(
        `${apiBasePath}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            teamId,
            action: "compact",
            roomId,
          }),
        },
      );
      const data: unknown = await response.json();

      if (response.status === 503 && isDegradedEnvelope(data)) {
        setDegradedBanner(data);
        return;
      }

      if (!response.ok) {
        const errObj = data as { error?: string };
        setErrorMessage(
          errObj.error ??
            `Failed to compact deltas for room (HTTP ${response.status}).`,
        );
        return;
      }

      const result = data as { compactedCount?: number };
      setStatusNotice(
        `Compacted ${result.compactedCount ?? 0} delta snapshot(s) for room ${roomId}.`,
      );
      await fetchRooms();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to compact VDR deltas.",
      );
    } finally {
      setCompactingRoomId(null);
    }
  };

  return (
    <section
      aria-label="Multi-Tier Virtual Data Rooms"
      className="space-y-6 rounded-lg border border-slate-200 bg-white p-6 shadow-sm"
    >
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Multi-Tier Virtual Data Rooms
          </h2>
          <p className="text-sm text-slate-600">
            Manage tiered data rooms with HMAC-SHA256 audit sealing and
            Lamport-clock delta compaction.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void fetchRooms()}
          disabled={loading}
          className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          {loading ? "Refreshing..." : "Refresh"}
        </button>
      </header>

      {degradedBanner && (
        <div
          role="alert"
          aria-live="assertive"
          className="rounded-md border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900"
        >
          <p className="font-semibold">
            Degraded Mode Active ({degradedBanner.code})
          </p>
          <p className="mt-1">{degradedBanner.message}</p>
          <p className="mt-1 font-mono text-xs text-amber-800">
            Correlation ID: {degradedBanner.correlation_id}
          </p>
          <button
            type="button"
            onClick={() => void fetchRooms()}
            className="mt-3 rounded bg-amber-700 px-3 py-1 text-xs font-medium text-white hover:bg-amber-800"
          >
            Retry Connection
          </button>
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          aria-live="assertive"
          className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800"
        >
          {errorMessage}
        </div>
      )}

      {statusNotice && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800"
        >
          {statusNotice}
        </div>
      )}

      <form
        onSubmit={(e) => void handleCreateRoom(e)}
        aria-label="Create Multi-Tier VDR Room"
        className="grid grid-cols-1 gap-3 rounded-md border border-slate-200 bg-slate-50 p-4 sm:grid-cols-3"
      >
        <div className="sm:col-span-1">
          <label
            htmlFor="vdr-room-name"
            className="block text-xs font-medium text-slate-700"
          >
            Room Name
          </label>
          <input
            id="vdr-room-name"
            type="text"
            required
            value={newRoomName}
            onChange={(e) => setNewRoomName(e.target.value)}
            placeholder="Series B Due Diligence"
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-slate-500 focus:outline-none"
          />
        </div>

        <div className="sm:col-span-1">
          <label
            htmlFor="vdr-tier-level"
            className="block text-xs font-medium text-slate-700"
          >
            Tier Level
          </label>
          <select
            id="vdr-tier-level"
            value={newTierLevel}
            onChange={(e) => setNewTierLevel(e.target.value as VdrTierLevel)}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-slate-500 focus:outline-none"
          >
            <option value="TIER_1">TIER_1 (Standard)</option>
            <option value="TIER_2">TIER_2 (Restricted)</option>
            <option value="TIER_3">TIER_3 (Executive Vault)</option>
          </select>
        </div>

        <div className="flex items-end sm:col-span-1">
          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-md bg-slate-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? "Creating..." : "Create VDR Room"}
          </button>
        </div>
      </form>

      {loading ? (
        <div
          role="status"
          aria-busy="true"
          className="rounded-md border border-slate-200 p-8 text-center text-sm text-slate-500"
        >
          Loading multi-tier virtual data rooms...
        </div>
      ) : rooms.length === 0 ? (
        <div
          role="status"
          className="rounded-md border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500"
        >
          No multi-tier virtual data rooms found for this team. Create your
          first room above to begin sealing documents.
        </div>
      ) : (
        <ul
          aria-label="Active Multi-Tier VDR Rooms"
          className="divide-y divide-slate-200 rounded-md border border-slate-200"
        >
          {rooms.map((room) => (
            <li
              key={room.id}
              className="flex flex-wrap items-center justify-between gap-4 p-4"
            >
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-slate-900">
                    {room.name}
                  </span>
                  <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700">
                    {room.tierLevel}
                  </span>
                  <span className="rounded bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-800">
                    {room.status}
                  </span>
                </div>
                <p className="font-mono text-xs text-slate-500">
                  v{room.version} · Lamport #{room.lamportClock} · Checksum{" "}
                  {room.auditChecksum.slice(0, 12)}…
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCompactRoom(room.id)}
                  disabled={compactingRoomId === room.id}
                  className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  {compactingRoomId === room.id
                    ? "Compacting..."
                    : "Compact Deltas"}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default MultiTierVdrPanel;
