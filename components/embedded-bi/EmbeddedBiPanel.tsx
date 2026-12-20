"use client";

import React, { useCallback, useEffect, useState } from "react";
import type {
  ReportScheduleDTO,
  ReportScheduleStatus,
} from "@/lib/embedded-bi/types";

type PanelViewState = "loading" | "empty" | "error" | "degraded" | "success";

interface ApiErrorPayload {
  error?: {
    code?: string;
    message?: string;
  };
}

interface ListSchedulesResponse extends ApiErrorPayload {
  data?: {
    items: ReportScheduleDTO[];
    count: number;
  };
  degraded?: boolean;
}

interface MutateScheduleResponse extends ApiErrorPayload {
  data?: ReportScheduleDTO;
  embedToken?: string;
  embedTokenExpiresAt?: string;
  degraded?: boolean;
}

const API_ENDPOINT = "/api/v2/docusend_papermaker/embedded-bi";

function createIdempotencyKey(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return `bi-${crypto.randomUUID()}`;
  }
  return `bi-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function EmbeddedBiPanel({ teamId }: { teamId: string }) {
  const [schedules, setSchedules] = useState<ReportScheduleDTO[]>([]);
  const [viewState, setViewState] = useState<PanelViewState>("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [dashboardSlug, setDashboardSlug] = useState("executive-revenue-kpi");
  const [cronExpression, setCronExpression] = useState("0 9 * * 1");
  const [jwtTtlSeconds, setJwtTtlSeconds] = useState(300);
  const [latestToken, setLatestToken] = useState<{
    token: string;
    expiresAt: string;
    dashboardSlug: string;
  } | null>(null);

  const loadSchedules = useCallback(async () => {
    setViewState("loading");
    setErrorMessage(null);
    try {
      const url = `${API_ENDPOINT}?teamId=${encodeURIComponent(teamId)}`;
      const response = await fetch(url, {
        method: "GET",
        credentials: "include",
        headers: {
          accept: "application/json",
        },
        cache: "no-store",
      });

      const payload = (await response.json()) as ListSchedulesResponse;
      if (response.status === 503) {
        setViewState("degraded");
        setErrorMessage(
          payload.error?.message ??
            "Embedded analytics service is temporarily degraded.",
        );
        return;
      }

      if (!response.ok) {
        setViewState("error");
        setErrorMessage(
          payload.error?.message ??
            `Failed to load schedules (HTTP ${response.status}).`,
        );
        return;
      }

      const items = payload.data?.items ?? [];
      setSchedules(items);

      if (payload.degraded || items.some((s) => s.status === "DEGRADED")) {
        setViewState("degraded");
      } else if (items.length === 0) {
        setViewState("empty");
      } else {
        setViewState("success");
      }
    } catch (err) {
      setViewState("error");
      setErrorMessage(
        err instanceof Error ? err.message : "Network error loading schedules.",
      );
    }
  }, [teamId]);

  useEffect(() => {
    void loadSchedules();
  }, [loadSchedules]);

  async function handleCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setErrorMessage(null);
    setLatestToken(null);

    try {
      const response = await fetch(API_ENDPOINT, {
        method: "POST",
        credentials: "include",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          teamId,
          idempotencyKey: createIdempotencyKey(),
          dashboardSlug: dashboardSlug.trim(),
          cronExpression: cronExpression.trim(),
          jwtTtlSeconds: Number(jwtTtlSeconds),
          payloadJson: {
            source: "EmbeddedBiPanel",
          },
        }),
      });

      const payload = (await response.json()) as MutateScheduleResponse;
      if (response.status === 503) {
        setViewState("degraded");
        setErrorMessage(
          payload.error?.message ??
            "Service temporarily degraded; please retry shortly.",
        );
        return;
      }

      if (!response.ok) {
        setErrorMessage(
          payload.error?.message ??
            `Unable to create report schedule (HTTP ${response.status}).`,
        );
        return;
      }

      if (payload.embedToken && payload.embedTokenExpiresAt && payload.data) {
        setLatestToken({
          token: payload.embedToken,
          expiresAt: payload.embedTokenExpiresAt,
          dashboardSlug: payload.data.dashboardSlug,
        });
      }

      await loadSchedules();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to create schedule.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleStatusTransition(
    schedule: ReportScheduleDTO,
    nextStatus: ReportScheduleStatus,
  ) {
    setBusyId(schedule.id);
    setErrorMessage(null);

    try {
      const response = await fetch(API_ENDPOINT, {
        method: "PATCH",
        credentials: "include",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          teamId,
          id: schedule.id,
          version: schedule.version,
          status: nextStatus,
        }),
      });

      const payload = (await response.json()) as MutateScheduleResponse;
      if (!response.ok) {
        setErrorMessage(
          payload.error?.message ??
            `Unable to update schedule (HTTP ${response.status}).`,
        );
        if (response.status === 409) {
          await loadSchedules();
        }
        return;
      }

      await loadSchedules();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to update schedule.",
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(schedule: ReportScheduleDTO) {
    setBusyId(schedule.id);
    setErrorMessage(null);

    try {
      const url = `${API_ENDPOINT}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(schedule.id)}&version=${schedule.version}`;
      const response = await fetch(url, {
        method: "DELETE",
        credentials: "include",
        headers: {
          accept: "application/json",
        },
      });

      const payload = (await response.json()) as ApiErrorPayload;
      if (!response.ok) {
        setErrorMessage(
          payload.error?.message ??
            `Unable to delete schedule (HTTP ${response.status}).`,
        );
        return;
      }

      await loadSchedules();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to delete schedule.",
      );
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section
      aria-label="Embedded Analytics & Executive Dashboards"
      className="space-y-6 rounded-lg border border-gray-200 bg-white p-6 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">
            Embedded Analytics &amp; Executive Dashboards
          </h2>
          <p className="text-sm text-gray-500">
            Manage scheduled executive reports and short-lived HS256 embed
            tokens for team <span className="font-mono">{teamId}</span>.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadSchedules()}
          disabled={viewState === "loading"}
          className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
        >
          Refresh
        </button>
      </div>

      {viewState === "degraded" && (
        <div
          role="status"
          className="rounded-md border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900"
        >
          <p className="font-medium">Degraded Mode</p>
          <p>
            {errorMessage ??
              "One or more embedded analytics schedules are currently degraded."}
          </p>
        </div>
      )}

      {errorMessage && viewState !== "degraded" && (
        <div
          role="alert"
          className="rounded-md border border-red-300 bg-red-50 p-4 text-sm text-red-800"
        >
          {errorMessage}
        </div>
      )}

      {latestToken && (
        <div className="rounded-md border border-emerald-300 bg-emerald-50 p-4 text-sm text-emerald-950">
          <p className="font-medium">
            Minted short-lived embed JWT for{" "}
            <span className="font-mono">{latestToken.dashboardSlug}</span>
          </p>
          <p className="mt-1 text-xs text-emerald-800">
            Expires at {latestToken.expiresAt}. Copy now — only its SHA-256 hash
            is stored server-side.
          </p>
          <pre className="mt-2 overflow-x-auto rounded bg-white p-2 font-mono text-xs text-gray-800">
            {latestToken.token}
          </pre>
        </div>
      )}

      <form
        onSubmit={(e) => void handleCreate(e)}
        className="grid grid-cols-1 gap-4 rounded-md border border-gray-100 bg-gray-50 p-4 md:grid-cols-4"
      >
        <label className="flex flex-col text-xs font-medium text-gray-700">
          Dashboard Slug
          <input
            type="text"
            required
            value={dashboardSlug}
            onChange={(e) => setDashboardSlug(e.target.value)}
            placeholder="executive-revenue-kpi"
            className="mt-1 rounded border border-gray-300 bg-white px-2.5 py-1.5 text-sm text-gray-900"
          />
        </label>

        <label className="flex flex-col text-xs font-medium text-gray-700">
          Cron Schedule
          <input
            type="text"
            required
            value={cronExpression}
            onChange={(e) => setCronExpression(e.target.value)}
            placeholder="0 9 * * 1"
            className="mt-1 rounded border border-gray-300 bg-white px-2.5 py-1.5 font-mono text-sm text-gray-900"
          />
        </label>

        <label className="flex flex-col text-xs font-medium text-gray-700">
          JWT TTL (seconds)
          <input
            type="number"
            min={30}
            max={3600}
            required
            value={jwtTtlSeconds}
            onChange={(e) => setJwtTtlSeconds(Number(e.target.value))}
            className="mt-1 rounded border border-gray-300 bg-white px-2.5 py-1.5 text-sm text-gray-900"
          />
        </label>

        <div className="flex items-end">
          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-md bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800 disabled:opacity-50"
          >
            {submitting ? "Creating..." : "Create Schedule"}
          </button>
        </div>
      </form>

      {viewState === "loading" && (
        <div role="status" className="py-8 text-center text-sm text-gray-500">
          Loading embedded analytics schedules...
        </div>
      )}

      {viewState === "empty" && (
        <div className="rounded-md border border-dashed border-gray-300 py-8 text-center text-sm text-gray-500">
          No report schedules configured for this team yet. Create one above to
          mint a short-lived embed JWT.
        </div>
      )}

      {viewState === "error" && schedules.length === 0 && (
        <div className="py-6 text-center text-sm text-gray-600">
          Unable to display schedules. Check your team permissions and retry.
        </div>
      )}

      {(viewState === "success" ||
        (viewState === "degraded" && schedules.length > 0)) && (
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200 text-left text-sm">
            <thead className="bg-gray-50 text-xs uppercase text-gray-500">
              <tr>
                <th className="px-3 py-2">Dashboard</th>
                <th className="px-3 py-2">Cron</th>
                <th className="px-3 py-2">TTL</th>
                <th className="px-3 py-2">Render p95</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Version</th>
                <th className="px-3 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200 bg-white">
              {schedules.map((schedule) => {
                const isBusy = busyId === schedule.id;
                const isPaused = schedule.status === "PAUSED";
                const isRevoked = schedule.status === "REVOKED";

                return (
                  <tr key={schedule.id}>
                    <td className="px-3 py-2 font-mono text-xs text-gray-900">
                      {schedule.dashboardSlug}
                    </td>
                    <td className="px-3 py-2 font-mono text-xs text-gray-700">
                      {schedule.cronExpression}
                    </td>
                    <td className="px-3 py-2 text-gray-700">
                      {schedule.jwtTtlSeconds}s
                    </td>
                    <td className="px-3 py-2 text-gray-700">
                      {schedule.renderP95Ms}ms
                    </td>
                    <td className="px-3 py-2">
                      <span className="inline-flex rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-800">
                        {schedule.status}
                      </span>
                    </td>
                    <td className="px-3 py-2 font-mono text-xs text-gray-600">
                      v{schedule.version}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <div className="inline-flex items-center gap-2">
                        {!isRevoked && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void handleStatusTransition(
                                schedule,
                                isPaused ? "ACTIVE" : "PAUSED",
                              )
                            }
                            className="rounded border border-gray-300 px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                          >
                            {isPaused ? "Resume" : "Pause"}
                          </button>
                        )}
                        {!isRevoked && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void handleStatusTransition(schedule, "REVOKED")
                            }
                            className="rounded border border-amber-300 px-2 py-1 text-xs font-medium text-amber-800 hover:bg-amber-50 disabled:opacity-50"
                          >
                            Revoke
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDelete(schedule)}
                          className="rounded border border-red-300 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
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
      )}
    </section>
  );
}
