"use client";

import React, { useCallback, useEffect, useState } from "react";

type VdrSearchStatus = "INDEXED" | "STALE" | "REINDEXING" | "DEGRADED";

interface MatchedBbox {
  documentId: string;
  folderId: string;
  page: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  citationText?: string;
  score?: number;
  pdfJsDeepLink?: string;
}

interface VdrSemanticSearchItem {
  id: string;
  teamId: string;
  idempotencyKey: string;
  dataroomId: string;
  queryText: string;
  matchedBboxJson: MatchedBbox;
  searchLatencyMs: number;
  status: VdrSearchStatus;
  version: number;
  auditChecksum: string;
  createdAt: string;
  updatedAt: string;
}

type PanelState = "loading" | "empty" | "error" | "degraded" | "success";

const API_BASE = "/api/v2/docusend_papermaker/vdr-semantic-search";
const STATUS_OPTIONS: VdrSearchStatus[] = [
  "INDEXED",
  "STALE",
  "REINDEXING",
  "DEGRADED",
];

export function VdrSemanticSearchPanel({ teamId }: { teamId: string }) {
  const [items, setItems] = useState<VdrSemanticSearchItem[]>([]);
  const [state, setState] = useState<PanelState>("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [dataroomId, setDataroomId] = useState("");
  const [queryText, setQueryText] = useState("");
  const [documentId, setDocumentId] = useState("");
  const [folderId, setFolderId] = useState("");
  const [page, setPage] = useState("1");
  const [citationText, setCitationText] = useState("");

  const fetchItems = useCallback(async () => {
    setState("loading");
    setErrorMessage(null);
    try {
      const res = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          credentials: "include",
          headers: { accept: "application/json" },
          cache: "no-store",
        },
      );
      const payload = (await res.json()) as {
        ok: boolean;
        data?: VdrSemanticSearchItem[];
        degraded?: boolean;
        message?: string;
      };
      if (!res.ok || !payload.ok) {
        setState("error");
        setErrorMessage(
          payload.message ?? `Failed to load search indexes (${res.status}).`,
        );
        return;
      }
      const rows = payload.data ?? [];
      setItems(rows);
      if (rows.length === 0) {
        setState("empty");
      } else if (
        payload.degraded ||
        rows.some((r) => r.status === "DEGRADED" || r.searchLatencyMs >= 250)
      ) {
        setState("degraded");
      } else {
        setState("success");
      }
    } catch (err) {
      setState("error");
      setErrorMessage(
        err instanceof Error ? err.message : "Network error loading indexes.",
      );
    }
  }, [teamId]);

  useEffect(() => {
    if (teamId) {
      void fetchItems();
    }
  }, [teamId, fetchItems]);

  async function handleCreate(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSubmitting(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await fetch(API_BASE, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          idempotencyKey: `ui-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          dataroomId: dataroomId.trim(),
          queryText: queryText.trim(),
          matchedBbox: {
            documentId: documentId.trim(),
            folderId: folderId.trim(),
            page: Number(page) || 1,
            x0: 0.1,
            y0: 0.2,
            x1: 0.85,
            y1: 0.32,
            citationText: citationText.trim() || undefined,
          },
          allowedFolderIds: [folderId.trim()],
          searchLatencyMs: 110,
        }),
      });
      const payload = (await res.json()) as {
        ok: boolean;
        degraded?: boolean;
        message?: string;
      };
      if (!res.ok || !payload.ok) {
        setErrorMessage(
          payload.message ?? `Failed to create search index (${res.status}).`,
        );
        return;
      }
      setQueryText("");
      setCitationText("");
      setStatusMessage(
        payload.degraded
          ? "Created index in DEGRADED state (SLA threshold exceeded)."
          : "Created semantic VDR search citation index.",
      );
      await fetchItems();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to create search index.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleStatusUpdate(
    item: VdrSemanticSearchItem,
    nextStatus: VdrSearchStatus,
  ) {
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await fetch(API_BASE, {
        method: "PATCH",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: item.id,
          teamId,
          expectedVersion: item.version,
          status: nextStatus,
        }),
      });
      const payload = (await res.json()) as {
        ok: boolean;
        message?: string;
      };
      if (!res.ok || !payload.ok) {
        setErrorMessage(
          payload.message ?? `Failed to update status (${res.status}).`,
        );
        return;
      }
      setStatusMessage(`Updated "${item.id}" to ${nextStatus}.`);
      await fetchItems();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to update status.",
      );
    }
  }

  async function handleDelete(item: VdrSemanticSearchItem) {
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(item.id)}`,
        {
          method: "DELETE",
          credentials: "include",
          headers: { accept: "application/json" },
        },
      );
      const payload = (await res.json()) as {
        ok: boolean;
        message?: string;
      };
      if (!res.ok || !payload.ok) {
        setErrorMessage(
          payload.message ?? `Failed to delete index (${res.status}).`,
        );
        return;
      }
      setStatusMessage(`Deleted index "${item.id}".`);
      await fetchItems();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to delete index.",
      );
    }
  }

  return (
    <section
      className="space-y-4 rounded-lg border border-neutral-200 bg-white p-4"
      data-feature-id="R35-F46"
      data-state={state}
    >
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-base font-semibold text-neutral-900">
            Semantic VDR Search &amp; Cited Page Deep-Linker
          </h2>
          <p className="text-xs text-neutral-500">
            R35-F46 · Folder-ACL filtered bbox PDF.js citations (&lt;250ms p95
            SLA)
          </p>
        </div>
        <button
          type="button"
          onClick={() => void fetchItems()}
          className="rounded border border-neutral-300 px-2.5 py-1 text-xs font-medium text-neutral-700 hover:bg-neutral-50"
        >
          Refresh
        </button>
      </div>

      {state === "degraded" && (
        <div
          role="alert"
          className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900"
        >
          Degraded SLA detected: one or more search entries are marked DEGRADED
          or exceeded the 250ms p95 latency target.
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="rounded border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-900"
        >
          {errorMessage}
        </div>
      )}

      {statusMessage && (
        <div className="rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
          {statusMessage}
        </div>
      )}

      <form
        onSubmit={(e) => void handleCreate(e)}
        className="grid grid-cols-1 gap-2 rounded border border-neutral-200 bg-neutral-50 p-3 sm:grid-cols-2"
      >
        <input
          type="text"
          required
          placeholder="Dataroom ID"
          value={dataroomId}
          onChange={(e) => setDataroomId(e.target.value)}
          className="rounded border border-neutral-300 px-2.5 py-1.5 text-xs"
        />
        <input
          type="text"
          required
          placeholder="Document ID"
          value={documentId}
          onChange={(e) => setDocumentId(e.target.value)}
          className="rounded border border-neutral-300 px-2.5 py-1.5 text-xs"
        />
        <input
          type="text"
          required
          placeholder="Folder ID (ACL scope)"
          value={folderId}
          onChange={(e) => setFolderId(e.target.value)}
          className="rounded border border-neutral-300 px-2.5 py-1.5 text-xs"
        />
        <input
          type="number"
          min={1}
          required
          placeholder="Page"
          value={page}
          onChange={(e) => setPage(e.target.value)}
          className="rounded border border-neutral-300 px-2.5 py-1.5 text-xs"
        />
        <input
          type="text"
          required
          placeholder="Semantic query text"
          value={queryText}
          onChange={(e) => setQueryText(e.target.value)}
          className="rounded border border-neutral-300 px-2.5 py-1.5 text-xs sm:col-span-2"
        />
        <input
          type="text"
          placeholder="Optional citation snippet"
          value={citationText}
          onChange={(e) => setCitationText(e.target.value)}
          className="rounded border border-neutral-300 px-2.5 py-1.5 text-xs sm:col-span-2"
        />
        <button
          type="submit"
          disabled={submitting}
          className="rounded bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50 sm:col-span-2"
        >
          {submitting ? "Indexing..." : "Create Citation Index"}
        </button>
      </form>

      {state === "loading" && (
        <p className="text-xs text-neutral-500">Loading search indexes...</p>
      )}

      {state === "empty" && (
        <p className="text-xs text-neutral-500">
          No semantic VDR search indexes recorded for this team yet.
        </p>
      )}

      {items.length > 0 && (
        <ul className="divide-y divide-neutral-200 rounded border border-neutral-200">
          {items.map((item) => (
            <li
              key={item.id}
              className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="space-y-0.5 text-xs">
                <div className="font-medium text-neutral-900">
                  {item.queryText}
                </div>
                <div className="text-neutral-500">
                  Room: {item.dataroomId} · Doc:{" "}
                  {item.matchedBboxJson.documentId} (p.
                  {item.matchedBboxJson.page}) · {item.searchLatencyMs}ms · v
                  {item.version}
                </div>
                {item.matchedBboxJson.pdfJsDeepLink && (
                  <a
                    href={item.matchedBboxJson.pdfJsDeepLink}
                    className="text-blue-700 underline"
                  >
                    Open cited bbox deep-link
                  </a>
                )}
              </div>
              <div className="flex items-center gap-2">
                <select
                  aria-label={`Status for ${item.queryText}`}
                  value={item.status}
                  onChange={(e) =>
                    void handleStatusUpdate(
                      item,
                      e.target.value as VdrSearchStatus,
                    )
                  }
                  className="rounded border border-neutral-300 px-2 py-1 text-xs"
                >
                  {STATUS_OPTIONS.map((status) => (
                    <option key={status} value={status}>
                      {status}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => void handleDelete(item)}
                  className="rounded border border-red-300 px-2 py-1 text-xs text-red-700 hover:bg-red-50"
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
