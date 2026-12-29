"use client";

import { useCallback, useEffect, useState } from "react";

type WorkspaceStatus = "ACTIVE" | "STANDALONE" | "DEGRADED" | "ARCHIVED";

interface WorkspaceSessionItem {
  id: string;
  teamId: string;
  idempotencyKey: string;
  userId: string;
  prefsJson: Record<string, unknown>;
  onboardingDone: boolean;
  lcpMs: number;
  status: WorkspaceStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

interface ListResponse {
  sessions: WorkspaceSessionItem[];
  degraded: boolean;
  slaThresholdMs: number;
}

type ViewState = "loading" | "empty" | "error" | "degraded" | "success";

const API_BASE = "/api/v2/docusend_papermaker/web-workspace";

export function WebWorkspacePanel({ teamId }: { teamId: string }) {
  const [sessions, setSessions] = useState<WorkspaceSessionItem[]>([]);
  const [slaThresholdMs, setSlaThresholdMs] = useState<number>(1200);
  const [viewState, setViewState] = useState<ViewState>("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [newKey, setNewKey] = useState("");
  const [newLcpMs, setNewLcpMs] = useState("820");
  const [newStatus, setNewStatus] = useState<WorkspaceStatus>("STANDALONE");
  const [newOnboardingDone, setNewOnboardingDone] = useState(false);

  const loadSessions = useCallback(async () => {
    if (!teamId.trim()) {
      setErrorMessage("A valid teamId is required.");
      setViewState("error");
      return;
    }

    setViewState("loading");
    setErrorMessage(null);

    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          credentials: "include",
          headers: { accept: "application/json" },
          cache: "no-store",
        },
      );

      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        setErrorMessage(
          body?.error?.message ??
            `Failed to load workspace sessions (${response.status}).`,
        );
        setViewState("error");
        return;
      }

      const data = (await response.json()) as ListResponse;
      setSessions(data.sessions ?? []);
      setSlaThresholdMs(data.slaThresholdMs ?? 1200);

      if (!data.sessions || data.sessions.length === 0) {
        setViewState("empty");
      } else if (data.degraded) {
        setViewState("degraded");
      } else {
        setViewState("success");
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Network error while loading workspace sessions.",
      );
      setViewState("error");
    }
  }, [teamId]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  async function handleCreate(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const idempotencyKey =
      newKey.trim() ||
      `ws-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const parsedLcp = Number.parseInt(newLcpMs, 10);
    const lcpMs =
      Number.isFinite(parsedLcp) && parsedLcp >= 0 ? parsedLcp : 820;

    setSubmitting(true);
    setErrorMessage(null);

    try {
      const response = await fetch(API_BASE, {
        method: "POST",
        credentials: "include",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          teamId,
          idempotencyKey,
          lcpMs,
          status: newStatus,
          onboardingDone: newOnboardingDone,
          prefsJson: { mode: newStatus.toLowerCase() },
          payloadJson: { source: "WebWorkspacePanel" },
        }),
      });

      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        setErrorMessage(
          body?.error?.message ??
            `Failed to bootstrap workspace session (${response.status}).`,
        );
        setViewState("error");
        return;
      }

      setNewKey("");
      await loadSessions();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to create session.",
      );
      setViewState("error");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleUpdateStatus(
    item: WorkspaceSessionItem,
    status: WorkspaceStatus,
  ) {
    setSubmitting(true);
    setErrorMessage(null);

    try {
      const response = await fetch(API_BASE, {
        method: "PATCH",
        credentials: "include",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          teamId,
          id: item.id,
          expectedVersion: item.version,
          status,
        }),
      });

      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        setErrorMessage(
          body?.error?.message ??
            `Failed to update session status (${response.status}).`,
        );
        setViewState("error");
        return;
      }

      await loadSessions();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to update session.",
      );
      setViewState("error");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDelete(item: WorkspaceSessionItem) {
    setSubmitting(true);
    setErrorMessage(null);

    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(item.id)}`,
        {
          method: "DELETE",
          credentials: "include",
          headers: { accept: "application/json" },
        },
      );

      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        setErrorMessage(
          body?.error?.message ??
            `Failed to delete session (${response.status}).`,
        );
        setViewState("error");
        return;
      }

      await loadSessions();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to delete session.",
      );
      setViewState("error");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section
      aria-label="Standalone Web Workspace Sessions"
      className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm"
    >
      <div className="mb-4 flex items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Web Workspace Bootstrap (R35-F38)
          </h2>
          <p className="text-sm text-slate-600">
            Standalone workspace sessions &amp; Core Web Vitals SLA (LCP &lt;{" "}
            {slaThresholdMs}ms)
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadSessions()}
          disabled={submitting}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Refresh
        </button>
      </div>

      {viewState === "degraded" && (
        <div
          role="status"
          className="mb-4 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          Degraded SLA detected: one or more sessions exceeded the{" "}
          {slaThresholdMs}ms LCP threshold or entered DEGRADED status.
        </div>
      )}

      {viewState === "error" && errorMessage && (
        <div
          role="alert"
          className="mb-4 rounded-md border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900"
        >
          {errorMessage}
        </div>
      )}

      <form
        onSubmit={(e) => void handleCreate(e)}
        className="mb-6 grid grid-cols-1 gap-3 rounded-md border border-slate-200 bg-slate-50 p-4 md:grid-cols-5"
      >
        <input
          type="text"
          value={newKey}
          onChange={(e) => setNewKey(e.target.value)}
          placeholder="Idempotency key (optional)"
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 md:col-span-2"
        />
        <input
          type="number"
          min={0}
          max={60000}
          value={newLcpMs}
          onChange={(e) => setNewLcpMs(e.target.value)}
          placeholder="LCP (ms)"
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
        />
        <select
          value={newStatus}
          onChange={(e) => setNewStatus(e.target.value as WorkspaceStatus)}
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
        >
          <option value="STANDALONE">STANDALONE</option>
          <option value="ACTIVE">ACTIVE</option>
          <option value="DEGRADED">DEGRADED</option>
          <option value="ARCHIVED">ARCHIVED</option>
        </select>
        <div className="flex items-center justify-between gap-2">
          <label className="flex items-center gap-1.5 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={newOnboardingDone}
              onChange={(e) => setNewOnboardingDone(e.target.checked)}
            />
            Onboarded
          </label>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-md bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? "Saving..." : "Bootstrap"}
          </button>
        </div>
      </form>

      {viewState === "loading" && (
        <div className="py-8 text-center text-sm text-slate-500">
          Loading workspace sessions...
        </div>
      )}

      {viewState === "empty" && (
        <div className="rounded-md border border-dashed border-slate-300 py-8 text-center text-sm text-slate-500">
          No workspace sessions bootstrapped for this team yet.
        </div>
      )}

      {(viewState === "success" || viewState === "degraded") &&
        sessions.length > 0 && (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
              <thead className="bg-slate-50 text-xs font-semibold uppercase text-slate-600">
                <tr>
                  <th className="px-3 py-2">Session ID</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">LCP (ms)</th>
                  <th className="px-3 py-2">Onboarding</th>
                  <th className="px-3 py-2">Version</th>
                  <th className="px-3 py-2">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {sessions.map((item) => {
                  const withinSla = item.lcpMs < slaThresholdMs;
                  return (
                    <tr key={item.id}>
                      <td className="px-3 py-2 font-mono text-xs text-slate-800">
                        {item.id}
                      </td>
                      <td className="px-3 py-2">
                        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-800">
                          {item.status}
                        </span>
                      </td>
                      <td
                        className={`px-3 py-2 font-medium ${
                          withinSla ? "text-emerald-700" : "text-amber-700"
                        }`}
                      >
                        {item.lcpMs}ms {withinSla ? "(OK)" : "(SLA Breach)"}
                      </td>
                      <td className="px-3 py-2 text-slate-700">
                        {item.onboardingDone ? "Done" : "Pending"}
                      </td>
                      <td className="px-3 py-2 text-slate-700">
                        v{item.version}
                      </td>
                      <td className="flex flex-wrap items-center gap-2 px-3 py-2">
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() =>
                            void handleUpdateStatus(
                              item,
                              item.status === "STANDALONE"
                                ? "ACTIVE"
                                : "STANDALONE",
                            )
                          }
                          className="rounded border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                        >
                          {item.status === "STANDALONE"
                            ? "Set ACTIVE"
                            : "Set STANDALONE"}
                        </button>
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() =>
                            void handleUpdateStatus(item, "ARCHIVED")
                          }
                          className="rounded border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                        >
                          Archive
                        </button>
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => void handleDelete(item)}
                          className="rounded border border-red-300 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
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
