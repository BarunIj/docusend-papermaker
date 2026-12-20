"use client";

import React, { useCallback, useEffect, useState } from "react";

type SnapshotStatus = "SYNCED" | "MERGING" | "CONFLICT" | "DEGRADED";

interface CrdtSnapshotItem {
  id: string;
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  roomId: string;
  stateVectorHex: string;
  activeEditors: number;
  propagationMs: number;
  status: SnapshotStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

interface ListApiResponse {
  featureId: string;
  teamId: string;
  items: CrdtSnapshotItem[];
  total: number;
  degraded?: boolean;
  error?: { code?: string; message?: string };
}

type PanelState = "loading" | "empty" | "error" | "degraded" | "success";

const API_ENDPOINT = "/api/v2/docusend_papermaker/crdt-collab";

function statusBadgeClass(status: SnapshotStatus): string {
  switch (status) {
    case "SYNCED":
      return "bg-emerald-100 text-emerald-800 border-emerald-200";
    case "MERGING":
      return "bg-sky-100 text-sky-800 border-sky-200";
    case "CONFLICT":
      return "bg-rose-100 text-rose-800 border-rose-200";
    case "DEGRADED":
      return "bg-amber-100 text-amber-800 border-amber-200";
  }
}

export function CrdtCollabPanel({ teamId }: { teamId: string }) {
  const [snapshots, setSnapshots] = useState<CrdtSnapshotItem[]>([]);
  const [panelState, setPanelState] = useState<PanelState>("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Create form state
  const [documentId, setDocumentId] = useState("");
  const [roomId, setRoomId] = useState("");
  const [stateVectorHex, setStateVectorHex] = useState("01020304");
  const [activeEditors, setActiveEditors] = useState("2");
  const [propagationMs, setPropagationMs] = useState("12");

  // Merge inline form state
  const [mergingId, setMergingId] = useState<string | null>(null);
  const [incomingHex, setIncomingHex] = useState("01040308");
  const [mergeEditors, setMergeEditors] = useState("3");
  const [mergeStatus, setMergeStatus] = useState<SnapshotStatus>("SYNCED");

  const loadSnapshots = useCallback(async () => {
    if (!teamId.trim()) {
      setPanelState("error");
      setErrorMessage("A valid teamId is required to load CRDT presence.");
      return;
    }

    setPanelState("loading");
    setErrorMessage(null);

    try {
      const url = `${API_ENDPOINT}?teamId=${encodeURIComponent(teamId)}`;
      const response = await fetch(url, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          accept: "application/json",
        },
      });

      const payload = (await response.json()) as ListApiResponse;
      if (!response.ok) {
        setPanelState("error");
        setErrorMessage(
          payload?.error?.message ??
            `Failed to fetch CRDT snapshots (HTTP ${response.status}).`,
        );
        return;
      }

      const items = Array.isArray(payload.items) ? payload.items : [];
      setSnapshots(items);

      const hasDegradedRecord = items.some(
        (item) => item.status === "DEGRADED",
      );
      if (payload.degraded || hasDegradedRecord) {
        setPanelState("degraded");
      } else if (items.length === 0) {
        setPanelState("empty");
      } else {
        setPanelState("success");
      }
    } catch (err) {
      setPanelState("error");
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Network error while loading CRDT collaboration snapshots.",
      );
    }
  }, [teamId]);

  useEffect(() => {
    void loadSnapshots();
  }, [loadSnapshots]);

  const handleCreate = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitting(true);
    setErrorMessage(null);

    try {
      const idempotencyKey = `crdt-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 10)}`;
      const response = await fetch(API_ENDPOINT, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          teamId,
          idempotencyKey,
          documentId: documentId.trim(),
          roomId: roomId.trim(),
          stateVectorHex: stateVectorHex.trim(),
          activeEditors: Number.parseInt(activeEditors, 10) || 1,
          propagationMs: Number.parseInt(propagationMs, 10) || 12,
          status: "SYNCED",
          payloadJson: {
            peerCount: Number.parseInt(activeEditors, 10) || 1,
          },
        }),
      });

      const data = (await response.json()) as {
        error?: { message?: string };
      };
      if (!response.ok) {
        setErrorMessage(
          data?.error?.message ??
            `Failed to create CRDT snapshot (HTTP ${response.status}).`,
        );
        return;
      }

      setDocumentId("");
      setRoomId("");
      await loadSnapshots();
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Unexpected error while creating CRDT snapshot.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleMerge = async (snapshot: CrdtSnapshotItem) => {
    setSubmitting(true);
    setErrorMessage(null);

    try {
      const response = await fetch(API_ENDPOINT, {
        method: "PATCH",
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          id: snapshot.id,
          teamId,
          expectedVersion: snapshot.version,
          incomingStateVectorHex: incomingHex.trim(),
          activeEditors:
            Number.parseInt(mergeEditors, 10) || snapshot.activeEditors,
          status: mergeStatus,
        }),
      });

      const data = (await response.json()) as {
        error?: { message?: string };
      };
      if (!response.ok) {
        setErrorMessage(
          data?.error?.message ??
            `Failed to merge CRDT snapshot (HTTP ${response.status}).`,
        );
        return;
      }

      setMergingId(null);
      await loadSnapshots();
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Unexpected error while merging CRDT snapshot.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (snapshotId: string) => {
    setSubmitting(true);
    setErrorMessage(null);

    try {
      const url = `${API_ENDPOINT}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(snapshotId)}`;
      const response = await fetch(url, {
        method: "DELETE",
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          accept: "application/json",
        },
      });

      const data = (await response.json()) as {
        error?: { message?: string };
      };
      if (!response.ok) {
        setErrorMessage(
          data?.error?.message ??
            `Failed to delete CRDT snapshot (HTTP ${response.status}).`,
        );
        return;
      }

      await loadSnapshots();
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Unexpected error while deleting CRDT snapshot.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section
      className="rounded-lg border border-neutral-200 bg-white p-6 shadow-sm"
      aria-label="CRDT Multiplayer Co-Editing and Presence"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-neutral-900">
            CRDT Multiplayer Co-Editing &amp; Presence
          </h2>
          <p className="text-sm text-neutral-500">
            Feature R35-F22 · Team {teamId}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadSnapshots()}
          disabled={submitting || panelState === "loading"}
          className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm font-medium text-neutral-700 hover:bg-neutral-50 disabled:opacity-50"
        >
          Refresh
        </button>
      </div>

      {panelState === "degraded" && (
        <div
          role="status"
          className="mb-4 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
        >
          CRDT sync is operating in degraded mode (circuit breaker active or
          degraded room state detected). Retry shortly to resume full sync.
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="mb-4 flex items-center justify-between gap-2 rounded-md border border-rose-300 bg-rose-50 p-3 text-sm text-rose-800"
        >
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={() => void loadSnapshots()}
            className="rounded border border-rose-300 bg-white px-2 py-1 text-xs font-medium text-rose-700 hover:bg-rose-100"
          >
            Retry
          </button>
        </div>
      )}

      <form
        onSubmit={(e) => void handleCreate(e)}
        className="mb-6 grid grid-cols-1 gap-3 rounded-md border border-neutral-200 bg-neutral-50 p-4 md:grid-cols-6"
      >
        <input
          type="text"
          required
          value={documentId}
          onChange={(e) => setDocumentId(e.target.value)}
          placeholder="Document ID"
          aria-label="Document ID"
          className="rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-sm"
        />
        <input
          type="text"
          required
          value={roomId}
          onChange={(e) => setRoomId(e.target.value)}
          placeholder="Room ID"
          aria-label="Room ID"
          className="rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-sm"
        />
        <input
          type="text"
          required
          value={stateVectorHex}
          onChange={(e) => setStateVectorHex(e.target.value)}
          placeholder="State Vector Hex"
          aria-label="State Vector Hex"
          className="rounded-md border border-neutral-300 bg-white px-3 py-1.5 font-mono text-sm"
        />
        <input
          type="number"
          min={0}
          max={10000}
          value={activeEditors}
          onChange={(e) => setActiveEditors(e.target.value)}
          placeholder="Editors"
          aria-label="Active Editors"
          className="rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-sm"
        />
        <input
          type="number"
          min={0}
          max={600000}
          value={propagationMs}
          onChange={(e) => setPropagationMs(e.target.value)}
          placeholder="Latency (ms)"
          aria-label="Propagation Latency ms"
          className="rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-sm"
        />
        <button
          type="submit"
          disabled={submitting}
          className="rounded-md bg-neutral-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50"
        >
          {submitting ? "Saving..." : "Create Snapshot"}
        </button>
      </form>

      {panelState === "loading" && (
        <div
          role="status"
          className="py-8 text-center text-sm text-neutral-500"
        >
          Loading CRDT collaboration snapshots...
        </div>
      )}

      {panelState === "empty" && (
        <div className="rounded-md border border-dashed border-neutral-300 py-8 text-center text-sm text-neutral-500">
          No CRDT room snapshots found for this team yet. Create one above to
          start multiplayer co-editing.
        </div>
      )}

      {(panelState === "success" || panelState === "degraded") &&
        snapshots.length > 0 && (
          <ul className="space-y-3">
            {snapshots.map((snapshot) => (
              <li
                key={snapshot.id}
                className="rounded-md border border-neutral-200 p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-neutral-900">
                        {snapshot.roomId}
                      </span>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-xs font-medium ${statusBadgeClass(snapshot.status)}`}
                      >
                        {snapshot.status}
                      </span>
                      <span className="text-xs text-neutral-500">
                        v{snapshot.version}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-neutral-600">
                      Doc: {snapshot.documentId} · Editors:{" "}
                      {snapshot.activeEditors} · Latency:{" "}
                      {snapshot.propagationMs}ms · Vector:{" "}
                      <code className="rounded bg-neutral-100 px-1 py-0.5 font-mono">
                        {snapshot.stateVectorHex}
                      </code>
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => {
                        setMergingId(
                          mergingId === snapshot.id ? null : snapshot.id,
                        );
                        setIncomingHex(snapshot.stateVectorHex);
                        setMergeEditors(String(snapshot.activeEditors));
                        setMergeStatus(snapshot.status);
                      }}
                      className="rounded-md border border-neutral-300 px-2.5 py-1 text-xs font-medium text-neutral-700 hover:bg-neutral-50"
                    >
                      {mergingId === snapshot.id ? "Cancel" : "Merge / Update"}
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleDelete(snapshot.id)}
                      className="rounded-md border border-rose-200 px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50"
                    >
                      Delete
                    </button>
                  </div>
                </div>

                {mergingId === snapshot.id && (
                  <div className="mt-3 grid grid-cols-1 gap-2 border-t border-neutral-100 pt-3 md:grid-cols-4">
                    <input
                      type="text"
                      value={incomingHex}
                      onChange={(e) => setIncomingHex(e.target.value)}
                      placeholder="Incoming State Vector Hex"
                      aria-label="Incoming State Vector Hex"
                      className="rounded-md border border-neutral-300 px-2.5 py-1 font-mono text-xs"
                    />
                    <input
                      type="number"
                      min={0}
                      max={10000}
                      value={mergeEditors}
                      onChange={(e) => setMergeEditors(e.target.value)}
                      aria-label="Updated Active Editors"
                      className="rounded-md border border-neutral-300 px-2.5 py-1 text-xs"
                    />
                    <select
                      value={mergeStatus}
                      onChange={(e) =>
                        setMergeStatus(e.target.value as SnapshotStatus)
                      }
                      aria-label="Updated Status"
                      className="rounded-md border border-neutral-300 px-2.5 py-1 text-xs"
                    >
                      <option value="SYNCED">SYNCED</option>
                      <option value="MERGING">MERGING</option>
                      <option value="CONFLICT">CONFLICT</option>
                      <option value="DEGRADED">DEGRADED</option>
                    </select>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleMerge(snapshot)}
                      className="rounded-md bg-sky-600 px-3 py-1 text-xs font-medium text-white hover:bg-sky-700 disabled:opacity-50"
                    >
                      Apply Merge
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
    </section>
  );
}

export default CrdtCollabPanel;
