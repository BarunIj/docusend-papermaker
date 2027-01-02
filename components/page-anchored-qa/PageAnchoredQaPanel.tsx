"use client";

import React, { useCallback, useEffect, useState } from "react";

type QaStatus = "OPEN" | "ANSWERED" | "ESCALATED" | "CLOSED" | "DEGRADED";

interface QaThreadItem {
  id: string;
  teamId: string;
  documentId: string;
  bidderGroupId: string;
  pageNumber: number;
  questionText: string;
  status: QaStatus;
  version: number;
  anchorJson?: {
    resolutionMode?: string;
    fallbackUsed?: boolean;
    textQuote?: { exact?: string } | null;
  };
  payloadJson?: {
    answerText?: string;
  };
  createdAt?: string;
  updatedAt?: string;
}

const API_BASE = "/api/v2/docusend_papermaker/page-anchored-qa";
const STATUS_OPTIONS: QaStatus[] = [
  "OPEN",
  "ANSWERED",
  "ESCALATED",
  "CLOSED",
  "DEGRADED",
];

export function PageAnchoredQaPanel({ teamId }: { teamId: string }) {
  const [threads, setThreads] = useState<QaThreadItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [degraded, setDegraded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [documentId, setDocumentId] = useState("");
  const [bidderGroupId, setBidderGroupId] = useState("");
  const [pageNumber, setPageNumber] = useState("1");
  const [questionText, setQuestionText] = useState("");
  const [quoteFallback, setQuoteFallback] = useState("");

  const loadThreads = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ teamId });
      if (bidderGroupId.trim()) {
        params.set("bidderGroupId", bidderGroupId.trim());
      }
      const response = await fetch(`${API_BASE}?${params.toString()}`, {
        method: "GET",
        credentials: "include",
        cache: "no-store",
      });
      const payload = (await response.json()) as {
        threads?: QaThreadItem[];
        degraded?: boolean;
        message?: string;
      };
      if (!response.ok) {
        setError(
          payload.message ?? `Failed to load threads (${response.status}).`,
        );
        setThreads([]);
        return;
      }
      setThreads(payload.threads ?? []);
      setDegraded(Boolean(payload.degraded));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Network error loading threads.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId, bidderGroupId]);

  useEffect(() => {
    void loadThreads();
  }, [loadThreads]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setSuccessMessage(null);
    try {
      const parsedPage = Number.parseInt(pageNumber, 10);
      const idempotencyKey = `f63-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const body = {
        teamId,
        idempotencyKey,
        documentId: documentId.trim(),
        bidderGroupId: bidderGroupId.trim(),
        pageNumber: Number.isNaN(parsedPage) ? 1 : parsedPage,
        questionText: questionText.trim(),
        anchor: quoteFallback.trim()
          ? { textQuote: { exact: quoteFallback.trim() } }
          : { coordinates: { x: 10, y: 20, width: 120, height: 24 } },
      };

      const response = await fetch(API_BASE, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = (await response.json()) as {
        thread?: QaThreadItem;
        degraded?: boolean;
        message?: string;
      };
      if (!response.ok) {
        setError(
          payload.message ?? `Failed to create thread (${response.status}).`,
        );
        return;
      }
      setQuestionText("");
      setQuoteFallback("");
      setDegraded(Boolean(payload.degraded));
      setSuccessMessage("Page-anchored Q&A thread created.");
      await loadThreads();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Network error creating thread.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleStatusChange(
    thread: QaThreadItem,
    nextStatus: QaStatus,
  ) {
    setError(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(API_BASE, {
        method: "PATCH",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          id: thread.id,
          expectedVersion: thread.version,
          bidderGroupId: thread.bidderGroupId,
          status: nextStatus,
        }),
      });
      const payload = (await response.json()) as { message?: string };
      if (!response.ok) {
        setError(
          payload.message ?? `Failed to update status (${response.status}).`,
        );
        return;
      }
      setSuccessMessage(`Thread updated to ${nextStatus}.`);
      await loadThreads();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Network error updating thread.",
      );
    }
  }

  async function handleDelete(thread: QaThreadItem) {
    setError(null);
    setSuccessMessage(null);
    try {
      const params = new URLSearchParams({
        teamId,
        id: thread.id,
        bidderGroupId: thread.bidderGroupId,
      });
      const response = await fetch(`${API_BASE}?${params.toString()}`, {
        method: "DELETE",
        credentials: "include",
      });
      const payload = (await response.json()) as { message?: string };
      if (!response.ok) {
        setError(
          payload.message ?? `Failed to delete thread (${response.status}).`,
        );
        return;
      }
      setSuccessMessage("Thread deleted.");
      await loadThreads();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Network error deleting thread.",
      );
    }
  }

  return (
    <section
      className="space-y-4 rounded-lg border p-4"
      data-testid="page-anchored-qa-panel"
    >
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">
          Inline Page-Anchored Q&amp;A &amp; Bidder-Isolated Threads
        </h2>
        <button
          type="button"
          onClick={() => void loadThreads()}
          className="rounded border px-3 py-1 text-sm"
        >
          Refresh
        </button>
      </div>

      {degraded && (
        <div
          role="status"
          className="rounded border border-amber-400 bg-amber-50 p-2 text-sm text-amber-900"
        >
          Degraded anchor state detected: one or more threads fell back or could
          not resolve exact page coordinates.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded border border-red-400 bg-red-50 p-2 text-sm text-red-900"
        >
          {error}
        </div>
      )}

      {successMessage && (
        <div
          role="status"
          className="rounded border border-emerald-400 bg-emerald-50 p-2 text-sm text-emerald-900"
        >
          {successMessage}
        </div>
      )}

      <form
        onSubmit={(e) => void handleCreate(e)}
        className="grid gap-2 md:grid-cols-2"
      >
        <input
          type="text"
          required
          placeholder="Document ID"
          value={documentId}
          onChange={(e) => setDocumentId(e.target.value)}
          className="rounded border px-2 py-1 text-sm"
        />
        <input
          type="text"
          required
          placeholder="Bidder Group ID"
          value={bidderGroupId}
          onChange={(e) => setBidderGroupId(e.target.value)}
          className="rounded border px-2 py-1 text-sm"
        />
        <input
          type="number"
          min={1}
          required
          placeholder="Page number"
          value={pageNumber}
          onChange={(e) => setPageNumber(e.target.value)}
          className="rounded border px-2 py-1 text-sm"
        />
        <input
          type="text"
          placeholder="Text quote fallback (optional)"
          value={quoteFallback}
          onChange={(e) => setQuoteFallback(e.target.value)}
          className="rounded border px-2 py-1 text-sm"
        />
        <textarea
          required
          placeholder="Enter page-anchored question..."
          value={questionText}
          onChange={(e) => setQuestionText(e.target.value)}
          className="rounded border px-2 py-1 text-sm md:col-span-2"
          rows={2}
        />
        <div className="md:col-span-2">
          <button
            type="submit"
            disabled={submitting}
            className="rounded bg-slate-900 px-3 py-1.5 text-sm text-white disabled:opacity-50"
          >
            {submitting ? "Creating..." : "Create Q&A Thread"}
          </button>
        </div>
      </form>

      {loading ? (
        <p className="text-sm text-slate-600">Loading threads...</p>
      ) : threads.length === 0 ? (
        <p className="text-sm text-slate-600">
          No page-anchored Q&amp;A threads found for this team.
        </p>
      ) : (
        <ul className="space-y-2">
          {threads.map((thread) => (
            <li
              key={thread.id}
              className="flex flex-col gap-2 rounded border p-3 text-sm md:flex-row md:items-center md:justify-between"
            >
              <div className="space-y-1">
                <div className="font-medium">
                  Page {thread.pageNumber} &middot; {thread.documentId} &middot;{" "}
                  <span className="font-mono text-xs">
                    {thread.bidderGroupId}
                  </span>
                </div>
                <p>{thread.questionText}</p>
                <div className="text-xs text-slate-500">
                  v{thread.version} &middot; Anchor:{" "}
                  {thread.anchorJson?.resolutionMode ?? "COORDINATE"}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <select
                  aria-label={`Status for thread ${thread.id}`}
                  value={thread.status}
                  onChange={(e) =>
                    void handleStatusChange(thread, e.target.value as QaStatus)
                  }
                  className="rounded border px-2 py-1 text-xs"
                >
                  {STATUS_OPTIONS.map((statusOption) => (
                    <option key={statusOption} value={statusOption}>
                      {statusOption}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => void handleDelete(thread)}
                  className="rounded border border-red-300 px-2 py-1 text-xs text-red-700"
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
