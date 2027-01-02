"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import type {
  DualCustodyReleaseRecord,
  DualCustodyReleaseStatus,
} from "@/lib/dual-custody-release/types";

const API_BASE = "/api/v2/docusend_papermaker/dual-custody-release";

const STATUS_OPTIONS: DualCustodyReleaseStatus[] = [
  "PENDING",
  "RELEASED",
  "REJECTED",
  "ESCALATED",
  "DEGRADED",
];

type PanelState = "loading" | "empty" | "ready" | "error" | "degraded";

export function DualCustodyReleasePanel({ teamId }: { teamId: string }) {
  const [records, setRecords] = useState<DualCustodyReleaseRecord[]>([]);
  const [panelState, setPanelState] = useState<PanelState>("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [folderId, setFolderId] = useState("");
  const [requiredQuorum, setRequiredQuorum] = useState(2);
  const [idempotencyKey, setIdempotencyKey] = useState("");

  const loadRecords = useCallback(async () => {
    setPanelState("loading");
    setErrorMessage(null);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        },
      );
      if (response.status === 503) {
        const body = (await response.json().catch(() => null)) as {
          message?: string;
        } | null;
        setErrorMessage(
          body?.message ?? "Service temporarily degraded (circuit open).",
        );
        setPanelState("degraded");
        return;
      }
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          message?: string;
        } | null;
        setErrorMessage(
          body?.message ?? `Request failed (${response.status}).`,
        );
        setPanelState("error");
        return;
      }
      const body = (await response.json()) as {
        data?: DualCustodyReleaseRecord[];
      };
      const items = Array.isArray(body.data) ? body.data : [];
      setRecords(items);
      if (items.some((item) => item.status === "DEGRADED")) {
        setPanelState("degraded");
      } else {
        setPanelState(items.length === 0 ? "empty" : "ready");
      }
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Failed to load dual-custody releases.",
      );
      setPanelState("error");
    }
  }, [teamId]);

  useEffect(() => {
    void loadRecords();
  }, [loadRecords]);

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const key =
        idempotencyKey.trim() ||
        `f59-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const response = await fetch(API_BASE, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          teamId,
          folderId: folderId.trim(),
          requiredQuorum: Number(requiredQuorum),
          idempotencyKey: key,
          payloadJson: {},
        }),
      });
      const body = (await response.json().catch(() => null)) as {
        message?: string;
        deduplicated?: boolean;
      } | null;
      if (response.status === 503) {
        setErrorMessage(body?.message ?? "Service temporarily degraded.");
        setPanelState("degraded");
        return;
      }
      if (!response.ok) {
        setErrorMessage(
          body?.message ?? `Failed to create release (${response.status}).`,
        );
        setPanelState("error");
        return;
      }
      setFolderId("");
      setIdempotencyKey("");
      setSuccessMessage(
        body?.deduplicated
          ? "Existing release returned (idempotent replay)."
          : "Dual-custody release request created.",
      );
      await loadRecords();
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Failed to create release.",
      );
      setPanelState("error");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleUpdateStatus(
    record: DualCustodyReleaseRecord,
    nextStatus: DualCustodyReleaseStatus,
  ) {
    setSubmitting(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(API_BASE, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: record.id,
          teamId,
          expectedVersion: record.version,
          status: nextStatus,
        }),
      });
      const body = (await response.json().catch(() => null)) as {
        message?: string;
      } | null;
      if (response.status === 503) {
        setErrorMessage(body?.message ?? "Service temporarily degraded.");
        setPanelState("degraded");
        return;
      }
      if (!response.ok) {
        setErrorMessage(
          body?.message ?? `Failed to update status (${response.status}).`,
        );
        setPanelState("error");
        return;
      }
      setSuccessMessage(`Release ${record.id} updated to ${nextStatus}.`);
      await loadRecords();
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Failed to update release.",
      );
      setPanelState("error");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDecision(
    record: DualCustodyReleaseRecord,
    decision: "APPROVE" | "REJECT",
  ) {
    setSubmitting(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(API_BASE, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: record.id,
          teamId,
          expectedVersion: record.version,
          decision,
        }),
      });
      const body = (await response.json().catch(() => null)) as {
        message?: string;
      } | null;
      if (response.status === 503) {
        setErrorMessage(body?.message ?? "Service temporarily degraded.");
        setPanelState("degraded");
        return;
      }
      if (!response.ok) {
        setErrorMessage(
          body?.message ?? `Failed to submit decision (${response.status}).`,
        );
        setPanelState("error");
        return;
      }
      setSuccessMessage(`Recorded ${decision} for release ${record.id}.`);
      await loadRecords();
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Failed to submit decision.",
      );
      setPanelState("error");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDelete(record: DualCustodyReleaseRecord) {
    setSubmitting(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(API_BASE, {
        method: "DELETE",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: record.id,
          teamId,
        }),
      });
      const body = (await response.json().catch(() => null)) as {
        message?: string;
      } | null;
      if (response.status === 503) {
        setErrorMessage(body?.message ?? "Service temporarily degraded.");
        setPanelState("degraded");
        return;
      }
      if (!response.ok) {
        setErrorMessage(
          body?.message ?? `Failed to delete release (${response.status}).`,
        );
        setPanelState("error");
        return;
      }
      setSuccessMessage(`Deleted release ${record.id}.`);
      await loadRecords();
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Failed to delete release.",
      );
      setPanelState("error");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section
      aria-label="Dual-Custody Two-Key Release Approval"
      className="space-y-4 rounded-lg border p-4"
    >
      <header className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold">
            Dual-Custody &ldquo;Two-Key&rdquo; Release Approval
          </h2>
          <p className="text-sm text-gray-600">
            Team: {teamId} · M-of-N release quorum with segregation of duties
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadRecords()}
          disabled={submitting || panelState === "loading"}
          className="rounded border px-3 py-1 text-sm"
        >
          Refresh
        </button>
      </header>

      {successMessage && (
        <div
          role="status"
          className="rounded border border-green-300 bg-green-50 p-2 text-sm text-green-900"
        >
          {successMessage}
        </div>
      )}

      {panelState === "degraded" && (
        <div
          role="alert"
          className="rounded border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900"
        >
          {errorMessage ??
            "One or more release operations are currently degraded."}
        </div>
      )}

      {panelState === "error" && (
        <div
          role="alert"
          className="rounded border border-red-300 bg-red-50 p-2 text-sm text-red-900"
        >
          {errorMessage ??
            "An error occurred while managing dual-custody releases."}
        </div>
      )}

      <form
        onSubmit={(e) => void handleCreate(e)}
        className="grid gap-3 rounded border p-3 sm:grid-cols-4"
      >
        <input
          type="text"
          required
          value={folderId}
          onChange={(e) => setFolderId(e.target.value)}
          placeholder="Folder ID"
          aria-label="Folder ID"
          className="rounded border px-2 py-1 text-sm"
        />
        <input
          type="number"
          min={1}
          max={10}
          value={requiredQuorum}
          onChange={(e) => setRequiredQuorum(Number(e.target.value))}
          aria-label="Required Quorum"
          className="rounded border px-2 py-1 text-sm"
        />
        <input
          type="text"
          value={idempotencyKey}
          onChange={(e) => setIdempotencyKey(e.target.value)}
          placeholder="Idempotency Key (optional)"
          aria-label="Idempotency Key"
          className="rounded border px-2 py-1 text-sm"
        />
        <button
          type="submit"
          disabled={submitting || !folderId.trim()}
          className="rounded bg-black px-3 py-1 text-sm text-white disabled:opacity-50"
        >
          {submitting ? "Working..." : "Create Release"}
        </button>
      </form>

      {panelState === "loading" && (
        <p className="text-sm text-gray-500">
          Loading dual-custody releases...
        </p>
      )}

      {panelState === "empty" && (
        <p className="text-sm text-gray-500">
          No dual-custody release requests found for this team.
        </p>
      )}

      {records.length > 0 && (
        <ul className="space-y-2">
          {records.map((record) => {
            const distinctApprovals = new Set(
              record.approvalsJson
                .filter(
                  (a) =>
                    a.decision === "APPROVE" &&
                    a.approverUserId !== record.createdByUserId,
                )
                .map((a) => a.approverUserId),
            ).size;
            return (
              <li
                key={record.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded border p-3 text-sm"
              >
                <div>
                  <div className="font-medium">
                    Folder: {record.folderId} · Status: {record.status}
                  </div>
                  <div className="text-xs text-gray-600">
                    ID: {record.id} · Quorum: {distinctApprovals}/
                    {record.requiredQuorum} · Version: v{record.version}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleDecision(record, "APPROVE")}
                    className="rounded border px-2 py-1 text-xs"
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleDecision(record, "REJECT")}
                    className="rounded border px-2 py-1 text-xs"
                  >
                    Reject
                  </button>
                  <select
                    aria-label={`Update status for ${record.id}`}
                    value={record.status}
                    disabled={submitting}
                    onChange={(e) =>
                      void handleUpdateStatus(
                        record,
                        e.target.value as DualCustodyReleaseStatus,
                      )
                    }
                    className="rounded border px-2 py-1 text-xs"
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
                    onClick={() => void handleDelete(record)}
                    className="rounded border border-red-300 px-2 py-1 text-xs text-red-700"
                  >
                    Delete
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
