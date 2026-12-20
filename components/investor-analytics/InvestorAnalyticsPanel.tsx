"use client";

import React, { useEffect, useState } from "react";

interface InvestorSessionSummary {
  id: string;
  documentId: string;
  viewerHash: string;
  totalPages: number;
  totalDwellMs: number;
  completionRate: number;
  status: string;
  version: number;
}

export interface InvestorAnalyticsPanelProps {
  teamId: string;
  documentId?: string;
}

export function InvestorAnalyticsPanel({
  teamId,
  documentId,
}: InvestorAnalyticsPanelProps) {
  const [sessions, setSessions] = useState<InvestorSessionSummary[]>([]);
  const [degraded, setDegraded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ teamId });
        if (documentId) params.set("documentId", documentId);
        const res = await fetch(
          `/api/v2/docusend_papermaker/tracked-page-by-page-investor-analytics?${params.toString()}`,
        );
        if (!res.ok) {
          const payload = (await res.json().catch(() => ({}))) as {
            error?: { message?: string };
          };
          throw new Error(
            payload.error?.message ?? `Request failed with ${res.status}`,
          );
        }
        const data = (await res.json()) as {
          sessions: InvestorSessionSummary[];
          degraded: boolean;
        };
        if (active) {
          setSessions(data.sessions ?? []);
          setDegraded(Boolean(data.degraded));
        }
      } catch (err) {
        if (active) {
          setError(
            err instanceof Error
              ? err.message
              : "Failed to load investor analytics.",
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [teamId, documentId]);

  return (
    <section
      aria-label="Tracked Page-by-Page Investor Analytics"
      className="rounded-lg border p-4 space-y-4"
    >
      <header className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">
          Page-by-Page Investor Analytics
        </h2>
        <span
          role="status"
          className="text-xs font-medium px-2 py-1 rounded border"
        >
          {degraded ? "Degraded Fallback" : "Live Telemetry"}
        </span>
      </header>

      {loading && (
        <p role="status" aria-busy="true" className="text-sm">
          Loading investor analytics sessions...
        </p>
      )}

      {!loading && error && (
        <div role="alert" className="rounded border p-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {!loading && !error && sessions.length === 0 && (
        <p className="text-sm">
          No tracked investor viewing sessions recorded yet.
        </p>
      )}

      {!loading && !error && sessions.length > 0 && (
        <ul className="divide-y">
          {sessions.map((s) => (
            <li
              key={s.id}
              className="py-2 flex items-center justify-between text-sm"
            >
              <div>
                <p className="font-medium">
                  Viewer {s.viewerHash.slice(0, 10)} · {s.status}
                </p>
                <p className="text-xs opacity-75">
                  Doc {s.documentId} · {s.totalPages} pages ·{" "}
                  {Math.round(s.completionRate * 100)}% completed
                </p>
              </div>
              <span className="text-xs font-mono">
                {(s.totalDwellMs / 1000).toFixed(1)}s dwell
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
