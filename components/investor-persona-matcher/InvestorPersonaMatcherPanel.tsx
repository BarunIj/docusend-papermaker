"use client";

import React, { useCallback, useEffect, useState } from "react";

import {
  INVESTOR_PERSONA_STATUSES,
  type InvestorPersonaMatchRecord,
  type InvestorPersonaStatus,
} from "@/lib/investor-persona-matcher/types";

const API_BASE = "/api/v2/docusend_papermaker/investor-persona-matcher";

interface InvestorPersonaMatcherPanelProps {
  teamId: string;
}

interface ListResponse {
  records: InvestorPersonaMatchRecord[];
  degraded: boolean;
}

export function InvestorPersonaMatcherPanel({
  teamId,
}: InvestorPersonaMatcherPanelProps) {
  const [records, setRecords] = useState<InvestorPersonaMatchRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [degraded, setDegraded] = useState<boolean>(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const [inviteDomain, setInviteDomain] = useState<string>("");
  const [keywordsInput, setKeywordsInput] = useState<string>("");
  const [sectionsInput, setSectionsInput] = useState<string>("");
  const [pageViews, setPageViews] = useState<string>("0");
  const [dwellSeconds, setDwellSeconds] = useState<string>("0");
  const [gdprOptOut, setGdprOptOut] = useState<boolean>(false);
  const [notes, setNotes] = useState<string>("");
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadMatches = useCallback(async () => {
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
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        throw new Error(
          body.error ?? `Failed to load matches (${response.status}).`,
        );
      }
      const data = (await response.json()) as ListResponse;
      setRecords(Array.isArray(data.records) ? data.records : []);
      setDegraded(Boolean(data.degraded));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load persona matches.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadMatches();
  }, [loadMatches]);

  async function handleCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    setSuccessMessage(null);

    try {
      const idempotencyKey = `f47-${teamId}-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 8)}`;

      const sectionsViewed = sectionsInput
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const thesisKeywords = keywordsInput
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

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
          inviteDomain: inviteDomain.trim().toLowerCase(),
          gdprOptOut,
          notes: notes.trim() || null,
          behavioralSignals: gdprOptOut
            ? undefined
            : {
                pageViews: Math.max(0, Number.parseInt(pageViews, 10) || 0),
                dwellSeconds: Math.max(0, Number.parseFloat(dwellSeconds) || 0),
                sectionsViewed,
                thesisKeywords,
              },
        }),
      });

      const body = (await response.json().catch(() => ({}))) as {
        error?: string;
        degraded?: boolean;
        idempotentReplay?: boolean;
      };

      if (!response.ok) {
        throw new Error(
          body.error ?? `Failed to create match (${response.status}).`,
        );
      }

      setDegraded(Boolean(body.degraded));
      setSuccessMessage(
        body.idempotentReplay
          ? "Replayed existing persona match."
          : "Investor persona match created.",
      );
      setInviteDomain("");
      setKeywordsInput("");
      setSectionsInput("");
      setPageViews("0");
      setDwellSeconds("0");
      setGdprOptOut(false);
      setNotes("");
      await loadMatches();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to create persona match.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleStatusUpdate(
    record: InvestorPersonaMatchRecord,
    nextStatus: InvestorPersonaStatus,
  ) {
    setBusyId(record.id);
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
          id: record.id,
          expectedVersion: record.version,
          status: nextStatus,
          gdprOptOut: nextStatus === "GDPR_OPTED_OUT" ? true : false,
        }),
      });

      const body = (await response.json().catch(() => ({}))) as {
        error?: string;
      };

      if (!response.ok) {
        throw new Error(
          body.error ?? `Failed to update status (${response.status}).`,
        );
      }

      setSuccessMessage(`Updated ${record.inviteDomain} to ${nextStatus}.`);
      await loadMatches();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to update match status.",
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(record: InvestorPersonaMatchRecord) {
    setBusyId(record.id);
    setError(null);
    setSuccessMessage(null);

    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(record.id)}`,
        {
          method: "DELETE",
          credentials: "include",
          cache: "no-store",
        },
      );

      const body = (await response.json().catch(() => ({}))) as {
        error?: string;
      };

      if (!response.ok) {
        throw new Error(
          body.error ?? `Failed to delete match (${response.status}).`,
        );
      }

      setSuccessMessage(`Deleted ${record.inviteDomain}.`);
      await loadMatches();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to delete persona match.",
      );
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section
      aria-label="Investor and Acquirer Persona Matcher"
      className="space-y-6 rounded-lg border border-neutral-200 bg-white p-6 shadow-sm"
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-neutral-900">
            Investor / Acquirer Persona &amp; Thesis Matcher
          </h2>
          <p className="text-sm text-neutral-600">
            R35-F47 behavioral thesis clustering with strict GDPR opt-out
            enforcement.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadMatches()}
          disabled={loading}
          className="rounded border border-neutral-300 px-3 py-1.5 text-sm font-medium text-neutral-700 hover:bg-neutral-50 disabled:opacity-50"
        >
          Refresh
        </button>
      </header>

      {degraded && (
        <div
          role="status"
          className="rounded border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          Service is currently running in degraded mode. Showing cached or
          limited state.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900"
        >
          {error}
        </div>
      )}

      {successMessage && (
        <div
          role="status"
          className="rounded border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
        >
          {successMessage}
        </div>
      )}

      <form
        onSubmit={(e) => void handleCreate(e)}
        className="grid gap-4 rounded-md border border-neutral-200 bg-neutral-50 p-4 md:grid-cols-2"
      >
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-neutral-700">Invite Domain</span>
          <input
            type="text"
            required
            placeholder="capital-partner.com"
            value={inviteDomain}
            onChange={(e) => setInviteDomain(e.target.value)}
            className="rounded border border-neutral-300 bg-white px-3 py-1.5 text-sm"
          />
        </label>

        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-neutral-700">
            Thesis Keywords (comma-separated)
          </span>
          <input
            type="text"
            placeholder="synergy, integration, ip"
            value={keywordsInput}
            onChange={(e) => setKeywordsInput(e.target.value)}
            disabled={gdprOptOut}
            className="rounded border border-neutral-300 bg-white px-3 py-1.5 text-sm disabled:bg-neutral-100"
          />
        </label>

        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-neutral-700">
            Sections Viewed (comma-separated)
          </span>
          <input
            type="text"
            placeholder="financials, cap-table, synergies"
            value={sectionsInput}
            onChange={(e) => setSectionsInput(e.target.value)}
            disabled={gdprOptOut}
            className="rounded border border-neutral-300 bg-white px-3 py-1.5 text-sm disabled:bg-neutral-100"
          />
        </label>

        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-neutral-700">Page Views</span>
            <input
              type="number"
              min={0}
              value={pageViews}
              onChange={(e) => setPageViews(e.target.value)}
              disabled={gdprOptOut}
              className="rounded border border-neutral-300 bg-white px-3 py-1.5 text-sm disabled:bg-neutral-100"
            />
          </label>

          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-neutral-700">Dwell Seconds</span>
            <input
              type="number"
              min={0}
              step="1"
              value={dwellSeconds}
              onChange={(e) => setDwellSeconds(e.target.value)}
              disabled={gdprOptOut}
              className="rounded border border-neutral-300 bg-white px-3 py-1.5 text-sm disabled:bg-neutral-100"
            />
          </label>
        </div>

        <label className="flex flex-col gap-1 text-sm md:col-span-2">
          <span className="font-medium text-neutral-700">Notes</span>
          <input
            type="text"
            placeholder="Optional context for thesis matching"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="rounded border border-neutral-300 bg-white px-3 py-1.5 text-sm"
          />
        </label>

        <label className="flex items-center gap-2 text-sm text-neutral-800">
          <input
            type="checkbox"
            checked={gdprOptOut}
            onChange={(e) => setGdprOptOut(e.target.checked)}
          />
          <span>Enforce GDPR Opt-Out (disable behavioral tracking)</span>
        </label>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={submitting || !inviteDomain.trim()}
            className="rounded bg-neutral-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50"
          >
            {submitting ? "Matching..." : "Create Match"}
          </button>
        </div>
      </form>

      {loading ? (
        <p className="text-sm text-neutral-600">Loading persona matches...</p>
      ) : records.length === 0 ? (
        <div className="rounded border border-dashed border-neutral-300 p-6 text-center text-sm text-neutral-600">
          No investor or acquirer persona matches yet for this team.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-neutral-200 text-sm">
            <thead>
              <tr className="text-left text-xs font-semibold uppercase tracking-wide text-neutral-500">
                <th className="px-3 py-2">Domain</th>
                <th className="px-3 py-2">Persona</th>
                <th className="px-3 py-2">Thesis Score</th>
                <th className="px-3 py-2">GDPR</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Version</th>
                <th className="px-3 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {records.map((record) => (
                <tr key={record.id}>
                  <td className="px-3 py-2 font-medium text-neutral-900">
                    {record.inviteDomain}
                  </td>
                  <td className="px-3 py-2 text-neutral-700">
                    {record.inferredPersona}
                  </td>
                  <td className="px-3 py-2 text-neutral-700">
                    {record.thesisScore.toFixed(2)}
                  </td>
                  <td className="px-3 py-2 text-neutral-700">
                    {record.gdprOptOut ? "Opted Out" : "Tracking"}
                  </td>
                  <td className="px-3 py-2">
                    <select
                      aria-label={`Status for ${record.inviteDomain}`}
                      value={record.status}
                      disabled={busyId === record.id}
                      onChange={(e) =>
                        void handleStatusUpdate(
                          record,
                          e.target.value as InvestorPersonaStatus,
                        )
                      }
                      className="rounded border border-neutral-300 bg-white px-2 py-1 text-xs"
                    >
                      {INVESTOR_PERSONA_STATUSES.map((status) => (
                        <option key={status} value={status}>
                          {status}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-3 py-2 text-neutral-500">
                    v{record.version}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <button
                      type="button"
                      disabled={busyId === record.id}
                      onClick={() => void handleDelete(record)}
                      className="rounded border border-red-200 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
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
