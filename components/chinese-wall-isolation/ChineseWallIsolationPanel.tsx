"use client";

import React, { useCallback, useEffect, useState } from "react";

type ChineseWallStatus = "ACTIVE" | "SIMULATED" | "REVOKED" | "DEGRADED";

interface IsolatedGroup {
  groupId: string;
  label: string;
  stage: string;
  isCleanTeam: boolean;
  memberIds: string[];
  allowedDocumentIds: string[];
}

interface SimulationSummary {
  totalAttempts: number;
  allowedViews: number;
  deniedCrossWallViews: number;
  deniedCleanTeamViews: number;
  crossWallViewsExposed: number;
  zeroCrossWallGuarantee: boolean;
}

interface ChineseWallPolicyItem {
  id: string;
  teamId: string;
  idempotencyKey: string;
  dataroomId: string;
  wallGroupKeyHash: string;
  isolatedGroups: IsolatedGroup[];
  cleanTeamOnly: boolean;
  status: ChineseWallStatus;
  version: number;
  auditChecksum: string;
  payload: {
    featureId: string;
    simulation?: SimulationSummary;
    notes?: string;
  };
  createdAt: string;
  updatedAt: string;
}

const API_BASE = "/api/v2/docusend_papermaker/chinese-wall-isolation";

export function ChineseWallIsolationPanel({ teamId }: { teamId: string }) {
  const [policies, setPolicies] = useState<ChineseWallPolicyItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [degraded, setDegraded] = useState<boolean>(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const [dataroomId, setDataroomId] = useState<string>("");
  const [groupAId, setGroupAId] = useState<string>("bidder-a");
  const [groupBId, setGroupBId] = useState<string>("bidder-b");
  const [cleanTeamOnly, setCleanTeamOnly] = useState<boolean>(true);
  const [notes, setNotes] = useState<string>("");

  const loadPolicies = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          credentials: "include",
          cache: "no-store",
        },
      );
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data?.message ?? `Request failed (${response.status})`);
      }
      const nextPolicies = Array.isArray(data?.policies) ? data.policies : [];
      setPolicies(nextPolicies);
      setDegraded(
        Boolean(data?.degraded) ||
          nextPolicies.some(
            (item: ChineseWallPolicyItem) => item.status === "DEGRADED",
          ),
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Failed to load Chinese-wall isolation policies.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadPolicies();
  }, [loadPolicies]);

  async function handleCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dataroomId.trim()) {
      setError("Dataroom ID is required.");
      return;
    }

    setSubmitting(true);
    setError(null);
    setSuccessMessage(null);

    try {
      const idempotencyKey = `f56-${dataroomId.trim()}-${Date.now()}`;
      const response = await fetch(API_BASE, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          idempotencyKey,
          dataroomId: dataroomId.trim(),
          cleanTeamOnly,
          notes: notes.trim() || undefined,
          isolatedGroups: [
            {
              groupId: groupAId.trim() || "bidder-a",
              label: "Bidder Group A",
              stage: "STAGE_1",
              isCleanTeam: false,
              memberIds: ["member-a1"],
              allowedDocumentIds: ["doc-a"],
            },
            {
              groupId: groupBId.trim() || "bidder-b",
              label: "Bidder Group B",
              stage: "STAGE_1",
              isCleanTeam: false,
              memberIds: ["member-b1"],
              allowedDocumentIds: ["doc-b"],
            },
          ],
          simulateAttempts: [
            {
              viewerGroupId: groupAId.trim() || "bidder-a",
              viewerId: "member-a1",
              targetGroupId: groupBId.trim() || "bidder-b",
              documentId: "doc-b",
              isCleanTeamMember: false,
            },
          ],
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data?.message ?? `Create failed (${response.status})`);
      }
      setSuccessMessage("Chinese-wall isolation policy created.");
      setDataroomId("");
      setNotes("");
      await loadPolicies();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Failed to create Chinese-wall policy.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleStatusUpdate(
    policy: ChineseWallPolicyItem,
    nextStatus: ChineseWallStatus,
  ) {
    setSubmitting(true);
    setError(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(API_BASE, {
        method: "PATCH",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          id: policy.id,
          expectedVersion: policy.version,
          status: nextStatus,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data?.message ?? `Update failed (${response.status})`);
      }
      setSuccessMessage(`Policy updated to ${nextStatus}.`);
      await loadPolicies();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to update policy status.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDelete(policy: ChineseWallPolicyItem) {
    setSubmitting(true);
    setError(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(policy.id)}&expectedVersion=${encodeURIComponent(String(policy.version))}`,
        {
          method: "DELETE",
          credentials: "include",
        },
      );
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data?.message ?? `Delete failed (${response.status})`);
      }
      setSuccessMessage("Policy deleted.");
      await loadPolicies();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete policy.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section
      aria-label="Multi-Stage Chinese-Wall and Clean-Team Isolation"
      className="space-y-4 rounded-lg border p-4"
    >
      <header className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold">
            Chinese-Wall &amp; Clean-Team Isolation (R35-F56)
          </h2>
          <p className="text-sm text-gray-600">
            Mutual-exclusion bidder walls with zero cross-wall exposure.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadPolicies()}
          disabled={loading || submitting}
          className="rounded border px-3 py-1 text-sm"
        >
          Refresh
        </button>
      </header>

      {degraded ? (
        <div
          role="alert"
          className="rounded border border-amber-400 bg-amber-50 p-3 text-sm text-amber-900"
        >
          Degraded mode detected: one or more isolation policies are in a
          DEGRADED state.
        </div>
      ) : null}

      {error ? (
        <div
          role="alert"
          className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-900"
        >
          {error}
        </div>
      ) : null}

      {successMessage ? (
        <div
          role="status"
          className="rounded border border-green-300 bg-green-50 p-3 text-sm text-green-900"
        >
          {successMessage}
        </div>
      ) : null}

      <form onSubmit={handleCreate} className="space-y-3 rounded border p-3">
        <h3 className="text-sm font-medium">Create Isolation Policy</h3>
        <div className="grid gap-2 sm:grid-cols-3">
          <input
            type="text"
            placeholder="Dataroom ID"
            value={dataroomId}
            onChange={(e) => setDataroomId(e.target.value)}
            required
            className="rounded border px-2 py-1 text-sm"
          />
          <input
            type="text"
            placeholder="Group A ID"
            value={groupAId}
            onChange={(e) => setGroupAId(e.target.value)}
            className="rounded border px-2 py-1 text-sm"
          />
          <input
            type="text"
            placeholder="Group B ID"
            value={groupBId}
            onChange={(e) => setGroupBId(e.target.value)}
            className="rounded border px-2 py-1 text-sm"
          />
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={cleanTeamOnly}
              onChange={(e) => setCleanTeamOnly(e.target.checked)}
            />
            Clean-team gate required
          </label>
          <input
            type="text"
            placeholder="Optional notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="flex-1 rounded border px-2 py-1 text-sm"
          />
          <button
            type="submit"
            disabled={submitting}
            className="rounded bg-black px-3 py-1 text-sm text-white disabled:opacity-50"
          >
            {submitting ? "Saving..." : "Create Policy"}
          </button>
        </div>
      </form>

      {loading ? (
        <p className="text-sm text-gray-500">Loading isolation policies...</p>
      ) : policies.length === 0 ? (
        <p className="text-sm text-gray-500">
          No Chinese-wall isolation policies configured for this team yet.
        </p>
      ) : (
        <ul className="space-y-2">
          {policies.map((policy) => (
            <li
              key={policy.id}
              className="flex flex-col gap-2 rounded border p-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="space-y-1 text-sm">
                <div className="font-medium">
                  Dataroom: {policy.dataroomId}{" "}
                  <span className="ml-2 rounded border px-1.5 py-0.5 text-xs">
                    {policy.status}
                  </span>
                  <span className="ml-2 text-xs text-gray-500">
                    v{policy.version}
                  </span>
                </div>
                <div className="text-xs text-gray-600">
                  Groups: {policy.isolatedGroups.length} · Clean-team only:{" "}
                  {policy.cleanTeamOnly ? "Yes" : "No"} · Cross-wall views
                  exposed:{" "}
                  {policy.payload.simulation?.crossWallViewsExposed ?? 0}
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={submitting || policy.status === "ACTIVE"}
                  onClick={() => void handleStatusUpdate(policy, "ACTIVE")}
                  className="rounded border px-2 py-1 text-xs disabled:opacity-50"
                >
                  Activate
                </button>
                <button
                  type="button"
                  disabled={submitting || policy.status === "DEGRADED"}
                  onClick={() => void handleStatusUpdate(policy, "DEGRADED")}
                  className="rounded border px-2 py-1 text-xs disabled:opacity-50"
                >
                  Mark Degraded
                </button>
                <button
                  type="button"
                  disabled={submitting || policy.status === "REVOKED"}
                  onClick={() => void handleStatusUpdate(policy, "REVOKED")}
                  className="rounded border px-2 py-1 text-xs disabled:opacity-50"
                >
                  Revoke
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleDelete(policy)}
                  className="rounded border border-red-300 px-2 py-1 text-xs text-red-700 disabled:opacity-50"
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
