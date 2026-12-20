"use client";

import React, { useCallback, useEffect, useState } from "react";

interface NumberedTreeEntry {
  indexNumber: string;
  category: string;
  folderPath: string;
  originalFilename: string;
  displayName: string;
}

interface NumberedTreeFolder {
  indexNumber: string;
  name: string;
  fileCount: number;
}

interface NumberedIndexTree {
  folders: NumberedTreeFolder[];
  entries: NumberedTreeEntry[];
  totalFiles: number;
  preservedOriginalFilenames: boolean;
  slaBudgetSecs: number;
  processingSecs: number;
  slaCompliant: boolean;
}

interface IndexBatchItem {
  id: string;
  teamId: string;
  dataroomId: string;
  fileCount: number;
  processingSecs: number;
  status: "STAGED" | "PUBLISHED" | "REJECTED" | "DEGRADED";
  version: number;
  auditChecksum: string;
  numberedTreeJson: NumberedIndexTree;
  createdAt: string;
}

const API_BASE = "/api/v2/docusend_papermaker/smart-folder-indexer";

export function SmartFolderIndexerPanel({ teamId }: { teamId: string }) {
  const [batches, setBatches] = useState<IndexBatchItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [degraded, setDegraded] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const [dataroomId, setDataroomId] = useState("dataroom-ma-001");
  const [filesText, setFilesText] = useState(
    "corporate/Board_Minutes_2025.pdf\nfinance/Q4_Audited_Financials.xlsx\nlegal/Master_Services_Agreement.pdf",
  );
  const [idempotencyKey, setIdempotencyKey] = useState("");

  const loadBatches = useCallback(async () => {
    if (!teamId.trim()) {
      setBatches([]);
      setLoading(false);
      return;
    }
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
      const body = await response.json();
      if (!response.ok) {
        setError(body?.message ?? "Failed to load smart folder index batches.");
        return;
      }
      const rows = (body?.data ?? []) as IndexBatchItem[];
      setBatches(rows);
      setDegraded(
        Boolean(body?.degraded) || rows.some((r) => r.status === "DEGRADED"),
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Network error loading index batches.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadBatches();
  }, [loadBatches]);

  async function handleCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    setSuccessMessage(null);

    const parsedFiles = filesText
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const parts = line.split(/[\\/]+/);
        const originalFilename = parts[parts.length - 1] ?? line;
        return {
          originalFilename,
          relativePath: line,
        };
      });

    if (parsedFiles.length === 0) {
      setError("Enter at least one file name or relative path.");
      setSubmitting(false);
      return;
    }

    const effectiveKey =
      idempotencyKey.trim() ||
      `f48-${dataroomId.trim()}-${Date.now()}-${parsedFiles.length}`;

    try {
      const response = await fetch(API_BASE, {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          idempotencyKey: effectiveKey,
          dataroomId: dataroomId.trim(),
          files: parsedFiles,
        }),
      });
      const body = await response.json();
      if (!response.ok) {
        setError(body?.message ?? "Failed to stage index batch.");
        return;
      }
      setSuccessMessage(
        body?.deduplicated
          ? "Idempotent replay returned existing staged index batch."
          : "Staged deterministic 1.1.1 preview ready for review.",
      );
      setIdempotencyKey("");
      await loadBatches();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Network error staging batch.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleStatusUpdate(
    batch: IndexBatchItem,
    nextStatus: IndexBatchItem["status"],
  ) {
    setError(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(API_BASE, {
        method: "PATCH",
        credentials: "include",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: batch.id,
          teamId,
          status: nextStatus,
          expectedVersion: batch.version,
        }),
      });
      const body = await response.json();
      if (!response.ok) {
        setError(body?.message ?? "Failed to update batch status.");
        return;
      }
      setSuccessMessage(`Batch ${batch.id} transitioned to ${nextStatus}.`);
      await loadBatches();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Network error updating batch.",
      );
    }
  }

  async function handleDelete(batch: IndexBatchItem) {
    setError(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(
        `${API_BASE}?id=${encodeURIComponent(batch.id)}&teamId=${encodeURIComponent(teamId)}`,
        {
          method: "DELETE",
          credentials: "include",
          cache: "no-store",
        },
      );
      const body = await response.json();
      if (!response.ok) {
        setError(body?.message ?? "Failed to delete index batch.");
        return;
      }
      setSuccessMessage(`Deleted index batch ${batch.id}.`);
      await loadBatches();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Network error deleting batch.",
      );
    }
  }

  return (
    <section
      aria-label="Smart Folder Auto-Classification & Numbered Indexer"
      className="space-y-4 rounded-lg border border-slate-200 bg-white p-4"
    >
      <header className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Smart Folder Auto-Classification &amp; Numbered Indexer
          </h2>
          <p className="text-sm text-slate-600">
            Deterministic 1.1.1 M&amp;A indexing with original filename
            preservation and human-in-the-loop staging preview.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadBatches()}
          disabled={loading}
          className="rounded border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Refresh
        </button>
      </header>

      {degraded && (
        <div
          role="status"
          className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
        >
          Degraded mode detected: one or more index batches exceeded the SLA
          budget (&lt;60s per 500 files) and require manual review before
          publishing.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900"
        >
          {error}
        </div>
      )}

      {successMessage && (
        <div
          role="status"
          className="rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-900"
        >
          {successMessage}
        </div>
      )}

      <form
        onSubmit={handleCreate}
        className="space-y-3 rounded border border-slate-200 bg-slate-50 p-3"
      >
        <div className="grid gap-3 md:grid-cols-2">
          <label className="block text-sm">
            <span className="font-medium text-slate-700">Dataroom ID</span>
            <input
              type="text"
              value={dataroomId}
              onChange={(e) => setDataroomId(e.target.value)}
              required
              className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
            />
          </label>
          <label className="block text-sm">
            <span className="font-medium text-slate-700">
              Idempotency Key (optional)
            </span>
            <input
              type="text"
              value={idempotencyKey}
              onChange={(e) => setIdempotencyKey(e.target.value)}
              placeholder="Auto-generated if blank"
              className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
            />
          </label>
        </div>
        <label className="block text-sm">
          <span className="font-medium text-slate-700">
            Files (one filename or relative path per line)
          </span>
          <textarea
            rows={4}
            value={filesText}
            onChange={(e) => setFilesText(e.target.value)}
            required
            className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
          />
        </label>
        <button
          type="submit"
          disabled={submitting}
          className="rounded bg-slate-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {submitting ? "Staging Preview..." : "Stage Numbered Index Preview"}
        </button>
      </form>

      {loading ? (
        <p className="text-sm text-slate-500">Loading index batches...</p>
      ) : batches.length === 0 ? (
        <div className="rounded border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">
          No index batches staged yet for this team.
        </div>
      ) : (
        <ul className="space-y-3">
          {batches.map((batch) => (
            <li
              key={batch.id}
              className="rounded border border-slate-200 p-3 text-sm"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-semibold text-slate-900">
                    {batch.dataroomId}
                  </span>{" "}
                  <span className="text-xs text-slate-500">
                    ({batch.fileCount} files · {batch.processingSecs}s · v
                    {batch.version})
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                    {batch.status}
                  </span>
                  {(batch.status === "STAGED" ||
                    batch.status === "DEGRADED") && (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          void handleStatusUpdate(batch, "PUBLISHED")
                        }
                        className="rounded bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700"
                      >
                        Publish
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void handleStatusUpdate(batch, "REJECTED")
                        }
                        className="rounded border border-amber-400 px-2.5 py-1 text-xs font-medium text-amber-800 hover:bg-amber-50"
                      >
                        Reject
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleDelete(batch)}
                    className="rounded border border-red-300 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
                  >
                    Delete
                  </button>
                </div>
              </div>
              {batch.numberedTreeJson?.entries?.length > 0 && (
                <ul className="mt-2 space-y-1 rounded bg-slate-50 p-2 font-mono text-xs text-slate-700">
                  {batch.numberedTreeJson.entries.map((entry) => (
                    <li key={`${batch.id}-${entry.indexNumber}`}>
                      <span className="font-semibold">{entry.indexNumber}</span>{" "}
                      [{entry.category}] {entry.originalFilename}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
