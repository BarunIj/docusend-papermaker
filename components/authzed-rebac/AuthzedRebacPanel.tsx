"use client";

import React, { useCallback, useEffect, useState } from "react";

const API_ENDPOINT = "/api/v2/docusend_papermaker/authzed-rebac";

type AuthzedIncidentStatus =
  "VERIFIED" | "ISOLATION_VIOLATION" | "MITIGATED" | "QUARANTINED" | "RESOLVED";

type IsolationDecision = "ALLOW" | "DENY" | "QUARANTINE";

interface OutboxEventItem {
  id: string;
  incidentId: string;
  teamId: string;
  eventType: string;
  deliveredAt: string | null;
  createdAt: string;
}

interface IncidentItem {
  id: string;
  teamId: string;
  idempotencyKey: string;
  zedToken: string;
  objectType: string;
  objectId: string;
  subjectId: string;
  relation: string;
  isolationDecision: IsolationDecision;
  status: AuthzedIncidentStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
  outboxEvents?: OutboxEventItem[];
}

export interface AuthzedRebacPanelProps {
  teamId: string;
}

const STATUS_OPTIONS: AuthzedIncidentStatus[] = [
  "VERIFIED",
  "ISOLATION_VIOLATION",
  "MITIGATED",
  "QUARANTINED",
  "RESOLVED",
];

const DECISION_OPTIONS: IsolationDecision[] = ["ALLOW", "DENY", "QUARANTINE"];

export function AuthzedRebacPanel({ teamId }: AuthzedRebacPanelProps) {
  const [incidents, setIncidents] = useState<IncidentItem[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [replaying, setReplaying] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const [zedToken, setZedToken] = useState<string>("zed_1001");
  const [objectType, setObjectType] = useState<string>("document");
  const [objectId, setObjectId] = useState<string>(`tenant:${teamId}:doc_01`);
  const [subjectId, setSubjectId] = useState<string>(
    `tenant:${teamId}:user_01`,
  );
  const [relation, setRelation] = useState<string>("view");
  const [isolationDecision, setIsolationDecision] =
    useState<IsolationDecision>("ALLOW");
  const [idempotencyKey, setIdempotencyKey] = useState<string>(
    `rebac-${Date.now()}`,
  );

  const fetchIncidents = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ teamId });
      if (statusFilter) {
        params.set("status", statusFilter);
      }
      const res = await fetch(`${API_ENDPOINT}?${params.toString()}`, {
        method: "GET",
        headers: {
          "x-team-id": teamId,
        },
        cache: "no-store",
      });
      const json = (await res.json()) as {
        data?: IncidentItem[];
        message?: string;
      };
      if (!res.ok) {
        throw new Error(
          json.message ?? `Failed to load incidents (${res.status})`,
        );
      }
      setIncidents(Array.isArray(json.data) ? json.data : []);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to load ReBAC incidents.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId, statusFilter]);

  useEffect(() => {
    void fetchIncidents();
  }, [fetchIncidents]);

  async function handleCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    setBanner(null);
    try {
      const res = await fetch(API_ENDPOINT, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-team-id": teamId,
        },
        body: JSON.stringify({
          teamId,
          idempotencyKey,
          zedToken,
          objectType,
          objectId,
          subjectId,
          relation,
          isolationDecision,
          payloadJson: { source: "AuthzedRebacPanel" },
        }),
      });
      const json = (await res.json()) as {
        data?: IncidentItem;
        idempotentReplay?: boolean;
        message?: string;
      };
      if (!res.ok) {
        throw new Error(json.message ?? `Create failed (${res.status})`);
      }
      setBanner(
        json.idempotentReplay
          ? `Idempotent replay returned existing record ${json.data?.id ?? ""}.`
          : `Recorded ReBAC isolation check ${json.data?.id ?? ""}.`,
      );
      setIdempotencyKey(`rebac-${Date.now()}`);
      await fetchIncidents();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to create ReBAC incident.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleStatusUpdate(
    incident: IncidentItem,
    nextStatus: AuthzedIncidentStatus,
  ) {
    setError(null);
    setBanner(null);
    try {
      const res = await fetch(API_ENDPOINT, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          "x-team-id": teamId,
        },
        body: JSON.stringify({
          id: incident.id,
          teamId,
          expectedVersion: incident.version,
          status: nextStatus,
        }),
      });
      const json = (await res.json()) as {
        data?: IncidentItem;
        message?: string;
      };
      if (!res.ok) {
        throw new Error(json.message ?? `Update failed (${res.status})`);
      }
      setBanner(
        `Updated incident ${incident.id} to ${nextStatus} (v${json.data?.version ?? incident.version + 1}).`,
      );
      await fetchIncidents();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to update incident.",
      );
    }
  }

  async function handleDelete(incidentId: string) {
    setError(null);
    setBanner(null);
    try {
      const params = new URLSearchParams({ id: incidentId, teamId });
      const res = await fetch(`${API_ENDPOINT}?${params.toString()}`, {
        method: "DELETE",
        headers: {
          "x-team-id": teamId,
        },
      });
      const json = (await res.json()) as {
        data?: { deletedOutboxCount?: number };
        message?: string;
      };
      if (!res.ok) {
        throw new Error(json.message ?? `Delete failed (${res.status})`);
      }
      setBanner(
        `Deleted incident ${incidentId} and cascaded ${json.data?.deletedOutboxCount ?? 0} outbox event(s).`,
      );
      await fetchIncidents();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to delete incident.",
      );
    }
  }

  async function handleReplayOutbox() {
    setReplaying(true);
    setError(null);
    setBanner(null);
    try {
      const res = await fetch(API_ENDPOINT, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-team-id": teamId,
        },
        body: JSON.stringify({
          action: "replay_outbox",
          teamId,
          limit: 50,
        }),
      });
      const json = (await res.json()) as {
        data?: { replayedCount?: number };
        message?: string;
      };
      if (!res.ok) {
        throw new Error(json.message ?? `Outbox replay failed (${res.status})`);
      }
      setBanner(
        `Replayed ${json.data?.replayedCount ?? 0} pending transactional outbox CloudEvent(s).`,
      );
      await fetchIncidents();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to replay outbox events.",
      );
    } finally {
      setReplaying(false);
    }
  }

  return (
    <section className="space-y-6 rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Authzed ReBAC &amp; Tenant Isolation
          </h2>
          <p className="text-sm text-slate-600">
            Tenant <span className="font-mono font-medium">{teamId}</span> —
            ZedToken causal checks, HMAC audit checksums, and transactional
            outbox replay.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleReplayOutbox()}
            disabled={replaying}
            className="rounded-md border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-sm font-medium text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
          >
            {replaying ? "Replaying Outbox..." : "Replay Outbox"}
          </button>
          <button
            type="button"
            onClick={() => void fetchIncidents()}
            disabled={loading}
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            {loading ? "Refreshing..." : "Refresh"}
          </button>
        </div>
      </header>

      {error && (
        <div
          role="alert"
          className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {error}
        </div>
      )}

      {banner && (
        <div
          role="status"
          className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
        >
          {banner}
        </div>
      )}

      <form
        onSubmit={(e) => void handleCreate(e)}
        className="grid grid-cols-1 gap-4 rounded-lg border border-slate-200 bg-slate-50 p-4 md:grid-cols-3"
      >
        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700">
          ZedToken
          <input
            type="text"
            value={zedToken}
            onChange={(e) => setZedToken(e.target.value)}
            required
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
          />
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700">
          Object Type
          <input
            type="text"
            value={objectType}
            onChange={(e) => setObjectType(e.target.value)}
            required
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
          />
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700">
          Object ID
          <input
            type="text"
            value={objectId}
            onChange={(e) => setObjectId(e.target.value)}
            required
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
          />
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700">
          Subject ID
          <input
            type="text"
            value={subjectId}
            onChange={(e) => setSubjectId(e.target.value)}
            required
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
          />
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700">
          Relation
          <input
            type="text"
            value={relation}
            onChange={(e) => setRelation(e.target.value)}
            required
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
          />
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700">
          Isolation Decision
          <select
            value={isolationDecision}
            onChange={(e) =>
              setIsolationDecision(e.target.value as IsolationDecision)
            }
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
          >
            {DECISION_OPTIONS.map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700 md:col-span-2">
          Idempotency Key
          <input
            type="text"
            value={idempotencyKey}
            onChange={(e) => setIdempotencyKey(e.target.value)}
            required
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-sm text-slate-900"
          />
        </label>

        <div className="flex items-end">
          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? "Recording..." : "Record ReBAC Check"}
          </button>
        </div>
      </form>

      <div className="flex items-center justify-between gap-4">
        <h3 className="text-sm font-semibold text-slate-800">
          Incidents ({incidents.length})
        </h3>
        <select
          aria-label="Filter by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-sm text-slate-700"
        >
          <option value="">All statuses</option>
          {STATUS_OPTIONS.map((st) => (
            <option key={st} value={st}>
              {st}
            </option>
          ))}
        </select>
      </div>

      <div className="overflow-x-auto rounded-lg border border-slate-200">
        <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase text-slate-600">
            <tr>
              <th className="px-3 py-2">Resource / Relation</th>
              <th className="px-3 py-2">Subject</th>
              <th className="px-3 py-2">ZedToken</th>
              <th className="px-3 py-2">Decision</th>
              <th className="px-3 py-2">Status (Version)</th>
              <th className="px-3 py-2">Outbox</th>
              <th className="px-3 py-2 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 bg-white">
            {incidents.length === 0 ? (
              <tr>
                <td
                  colSpan={7}
                  className="px-3 py-6 text-center text-sm text-slate-500"
                >
                  {loading
                    ? "Loading Authzed ReBAC records..."
                    : "No ReBAC isolation incidents recorded for this tenant."}
                </td>
              </tr>
            ) : (
              incidents.map((item) => {
                const pendingOutbox = (item.outboxEvents ?? []).filter(
                  (ev) => !ev.deliveredAt,
                ).length;
                return (
                  <tr key={item.id}>
                    <td className="px-3 py-2 font-mono text-xs text-slate-900">
                      <div>
                        {item.objectType}:{item.objectId}
                      </div>
                      <div className="text-slate-500">rel: {item.relation}</div>
                    </td>
                    <td className="px-3 py-2 font-mono text-xs text-slate-700">
                      {item.subjectId}
                    </td>
                    <td className="px-3 py-2 font-mono text-xs text-slate-700">
                      {item.zedToken}
                    </td>
                    <td className="px-3 py-2">
                      <span className="inline-flex rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-800">
                        {item.isolationDecision}
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      <select
                        aria-label={`Status for ${item.id}`}
                        value={item.status}
                        onChange={(e) =>
                          void handleStatusUpdate(
                            item,
                            e.target.value as AuthzedIncidentStatus,
                          )
                        }
                        className="rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800"
                      >
                        {STATUS_OPTIONS.map((st) => (
                          <option key={st} value={st}>
                            {st}
                          </option>
                        ))}
                      </select>
                      <span className="ml-2 font-mono text-xs text-slate-500">
                        v{item.version}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-xs text-slate-600">
                      {pendingOutbox} pending /{" "}
                      {(item.outboxEvents ?? []).length} total
                    </td>
                    <td className="px-3 py-2 text-right">
                      <button
                        type="button"
                        onClick={() => void handleDelete(item.id)}
                        className="rounded border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-100"
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export default AuthzedRebacPanel;
