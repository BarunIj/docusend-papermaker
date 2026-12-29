"use client";

import { type FormEvent, useCallback, useEffect, useState } from "react";

type TriageStatus = "ANSWERED" | "ESCALATED" | "REJECTED" | "DEGRADED";

interface Citation {
  documentId: string;
  pageNumber: number;
  x: number;
  y: number;
  width: number;
  height: number;
  excerpt: string;
}

interface TriageItem {
  id: string;
  teamId: string;
  idempotencyKey: string;
  bidderGroupId: string;
  questionText: string;
  extractiveAnswer: string;
  citationsJson: Citation[];
  triageLatencyMins: number;
  status: TriageStatus;
  version: number;
  auditChecksum: string;
  createdAt: string;
  updatedAt: string;
}

interface SlaSummary {
  totalCount: number;
  medianLatencyMins: number;
  slaThresholdMins: number;
  withinSla: boolean;
}

const API_BASE = "/api/v2/docusend_papermaker/diligence-qa-triage";

export function DiligenceQaTriagePanel({ teamId }: { teamId: string }) {
  const [items, setItems] = useState<TriageItem[]>([]);
  const [sla, setSla] = useState<SlaSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [degraded, setDegraded] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const [bidderGroupId, setBidderGroupId] = useState("");
  const [questionText, setQuestionText] = useState("");
  const [extractiveAnswer, setExtractiveAnswer] = useState("");
  const [documentId, setDocumentId] = useState("");
  const [pageNumber, setPageNumber] = useState("1");
  const [excerpt, setExcerpt] = useState("");

  const loadItems = useCallback(async () => {
    setLoading(true);
    setError(null);
    setDegraded(false);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          credentials: "include",
          cache: "no-store",
        },
      );
      if (response.status === 503) {
        setDegraded(true);
        const body = (await response.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        setError(
          body?.error?.message ??
            "Diligence Q&A triage is temporarily degraded.",
        );
        return;
      }
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        throw new Error(
          body?.error?.message ?? `Request failed (${response.status})`,
        );
      }
      const data = (await response.json()) as {
        items: TriageItem[];
        sla: SlaSummary;
      };
      setItems(data.items ?? []);
      setSla(data.sla ?? null);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load Q&A items.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadItems();
  }, [loadItems]);

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    setNotice(null);
    setDegraded(false);
    try {
      const idempotencyKey = `ui-${teamId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const response = await fetch(API_BASE, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          teamId,
          idempotencyKey,
          bidderGroupId: bidderGroupId.trim(),
          questionText: questionText.trim(),
          extractiveAnswer: extractiveAnswer.trim(),
          citations: [
            {
              documentId: documentId.trim(),
              pageNumber: Number.parseInt(pageNumber, 10) || 1,
              x: 72,
              y: 120,
              width: 420,
              height: 48,
              excerpt: excerpt.trim(),
            },
          ],
        }),
      });
      if (response.status === 503) {
        setDegraded(true);
      }
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        throw new Error(
          body?.error?.message ?? `Create failed (${response.status})`,
        );
      }
      setBidderGroupId("");
      setQuestionText("");
      setExtractiveAnswer("");
      setDocumentId("");
      setPageNumber("1");
      setExcerpt("");
      setNotice("Q&A triage record created with verified citation.");
      await loadItems();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to create Q&A item.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleUpdateStatus(item: TriageItem, status: TriageStatus) {
    setError(null);
    setNotice(null);
    setDegraded(false);
    try {
      const response = await fetch(API_BASE, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: item.id,
          teamId,
          expectedVersion: item.version,
          status,
        }),
      });
      if (response.status === 503) {
        setDegraded(true);
      }
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        throw new Error(
          body?.error?.message ?? `Update failed (${response.status})`,
        );
      }
      setNotice(`Updated status to ${status}.`);
      await loadItems();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update status.");
    }
  }

  async function handleDelete(item: TriageItem) {
    setError(null);
    setNotice(null);
    setDegraded(false);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(item.id)}`,
        {
          method: "DELETE",
          credentials: "include",
        },
      );
      if (response.status === 503) {
        setDegraded(true);
      }
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        throw new Error(
          body?.error?.message ?? `Delete failed (${response.status})`,
        );
      }
      setNotice("Deleted Q&A triage record.");
      await loadItems();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete record.");
    }
  }

  return (
    <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            AI Diligence Q&amp;A Auto-Triage &amp; Citation Router
          </h2>
          <p className="text-sm text-slate-600">
            Strict extractive citation-only answers with page-coordinate routing
            (R35-F41).
          </p>
        </div>
        {sla && (
          <div className="rounded bg-slate-100 px-3 py-1 text-xs font-medium text-slate-700">
            Median latency: {sla.medianLatencyMins}m / {sla.slaThresholdMins}m
            SLA ({sla.withinSla ? "Healthy" : "SLA Breached"})
          </div>
        )}
      </header>

      {degraded && (
        <div
          role="alert"
          className="rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
        >
          Service degraded: circuit breaker is temporarily open. Please retry
          shortly.
        </div>
      )}

      {error && !degraded && (
        <div
          role="alert"
          className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800"
        >
          {error}
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="rounded border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-800"
        >
          {notice}
        </div>
      )}

      <form
        onSubmit={handleCreate}
        className="grid gap-3 rounded border border-slate-200 p-3 md:grid-cols-2"
      >
        <input
          className="rounded border border-slate-300 px-3 py-2 text-sm"
          placeholder="Bidder Group ID"
          value={bidderGroupId}
          onChange={(e) => setBidderGroupId(e.target.value)}
          required
        />
        <input
          className="rounded border border-slate-300 px-3 py-2 text-sm"
          placeholder="Document ID"
          value={documentId}
          onChange={(e) => setDocumentId(e.target.value)}
          required
        />
        <input
          className="rounded border border-slate-300 px-3 py-2 text-sm md:col-span-2"
          placeholder="Diligence question"
          value={questionText}
          onChange={(e) => setQuestionText(e.target.value)}
          required
        />
        <textarea
          className="rounded border border-slate-300 px-3 py-2 text-sm md:col-span-2"
          placeholder="Extractive answer"
          rows={2}
          value={extractiveAnswer}
          onChange={(e) => setExtractiveAnswer(e.target.value)}
          required
        />
        <input
          type="number"
          min={1}
          className="rounded border border-slate-300 px-3 py-2 text-sm"
          placeholder="Page number"
          value={pageNumber}
          onChange={(e) => setPageNumber(e.target.value)}
          required
        />
        <input
          className="rounded border border-slate-300 px-3 py-2 text-sm"
          placeholder="Citation excerpt"
          value={excerpt}
          onChange={(e) => setExcerpt(e.target.value)}
          required
        />
        <button
          type="submit"
          disabled={submitting}
          className="rounded bg-slate-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 md:col-span-2"
        >
          {submitting ? "Creating…" : "Create Cited Triage Entry"}
        </button>
      </form>

      {loading ? (
        <p className="text-sm text-slate-500">
          Loading diligence Q&amp;A triage records…
        </p>
      ) : items.length === 0 ? (
        <p className="rounded border border-dashed border-slate-300 p-4 text-sm text-slate-500">
          No diligence Q&amp;A triage records yet for this team.
        </p>
      ) : (
        <ul className="space-y-3">
          {items.map((item) => (
            <li
              key={item.id}
              className="space-y-2 rounded border border-slate-200 p-3 text-sm"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-medium text-slate-900">
                  {item.questionText}
                </div>
                <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                  {item.status} · v{item.version} · {item.triageLatencyMins}m
                </span>
              </div>
              <p className="text-slate-700">{item.extractiveAnswer}</p>
              <div className="text-xs text-slate-500">
                Bidder: {item.bidderGroupId} · Citations:{" "}
                {item.citationsJson.length} · Checksum:{" "}
                {item.auditChecksum.slice(0, 12)}…
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void handleUpdateStatus(item, "ANSWERED")}
                  className="rounded border border-slate-300 px-2 py-1 text-xs"
                >
                  Mark Answered
                </button>
                <button
                  type="button"
                  onClick={() => void handleUpdateStatus(item, "ESCALATED")}
                  className="rounded border border-amber-300 px-2 py-1 text-xs text-amber-800"
                >
                  Escalate
                </button>
                <button
                  type="button"
                  onClick={() => void handleUpdateStatus(item, "REJECTED")}
                  className="rounded border border-red-300 px-2 py-1 text-xs text-red-700"
                >
                  Reject
                </button>
                <button
                  type="button"
                  onClick={() => void handleDelete(item)}
                  className="rounded border border-slate-300 px-2 py-1 text-xs text-slate-600"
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
