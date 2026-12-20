"use client";

import React, { useCallback, useEffect, useState } from "react";

interface SearchHit {
  docId: string;
  title: string;
  snippet: string;
  lexicalScore: number;
  lexicalRank: number | null;
  vectorScore: number;
  vectorRank: number | null;
  rrfScore: number;
  aclVerified: boolean;
}

interface CheckpointSummary {
  id: string;
  teamId: string;
  idempotencyKey: string;
  indexName: string;
  cursorToken: string;
  indexedDocCount: number;
  status: string;
  version: number;
  auditChecksum: string;
  updatedAt: string;
}

export interface HybridSearchPanelProps {
  teamId: string;
}

const API_BASE = "/api/v2/docusend_papermaker/hybrid-search";

export function HybridSearchPanel({ teamId }: HybridSearchPanelProps) {
  const [checkpoints, setCheckpoints] = useState<CheckpointSummary[]>([]);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [aclFilteredCount, setAclFilteredCount] = useState<number>(0);
  const [indexName, setIndexName] = useState<string>("docs-primary");
  const [cursorToken, setCursorToken] = useState<string>("cursor-0001");
  const [query, setQuery] = useState<string>("");
  const [docTitle, setDocTitle] = useState<string>("Enterprise MSA Agreement");
  const [docContent, setDocContent] = useState<string>(
    "Master services agreement covering hybrid lexical BM25 and quantized vector search indexing.",
  );
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const loadCheckpoints = useCallback(async () => {
    if (!teamId) return;
    setLoading(true);
    setErrorMessage(null);
    try {
      const params = new URLSearchParams({ teamId });
      const res = await fetch(`${API_BASE}?${params.toString()}`, {
        method: "GET",
        headers: { accept: "application/json" },
        cache: "no-store",
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error?.message ?? "Failed to load checkpoints.");
      }
      setCheckpoints(Array.isArray(json.checkpoints) ? json.checkpoints : []);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to load checkpoints.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadCheckpoints();
  }, [loadCheckpoints]);

  const handleRunSearch = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!query.trim()) return;
    setLoading(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const params = new URLSearchParams({
        teamId,
        query: query.trim(),
        topK: "10",
      });
      if (indexName.trim()) {
        params.set("indexName", indexName.trim());
      }
      const res = await fetch(`${API_BASE}?${params.toString()}`, {
        method: "GET",
        headers: { accept: "application/json" },
        cache: "no-store",
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error?.message ?? "Hybrid search failed.");
      }
      setHits(Array.isArray(json.hits) ? json.hits : []);
      setAclFilteredCount(
        typeof json.aclFilteredCount === "number" ? json.aclFilteredCount : 0,
      );
      setStatusMessage(
        `Returned ${json.hits?.length ?? 0} RRF-ranked result(s) (${json.aclFilteredCount ?? 0} filtered by R22 ACL).`,
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Hybrid search failed.",
      );
    } finally {
      setLoading(false);
    }
  };

  const handleCreateCheckpoint = async (event: React.FormEvent) => {
    event.preventDefault();
    setLoading(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const idempotencyKey = `ui-${indexName}-${cursorToken}-${Date.now()}`;
      const res = await fetch(API_BASE, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          idempotencyKey,
          indexName: indexName.trim(),
          cursorToken: cursorToken.trim(),
          status: "SYNCED",
          documents: [
            {
              docId: `doc-${Date.now()}`,
              title: docTitle.trim(),
              content: docContent.trim(),
              embedding: [0.85, 0.42, 0.15, 0.73],
              aclRoles: ["ADMIN", "MANAGER", "MEMBER"],
            },
          ],
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(
          json?.error?.message ?? "Failed to create sync checkpoint.",
        );
      }
      setStatusMessage(
        `Checkpoint ${json.checkpoint?.id ?? ""} synced at ${json.checkpoint?.cursorToken ?? cursorToken}.`,
      );
      await loadCheckpoints();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to create checkpoint.",
      );
    } finally {
      setLoading(false);
    }
  };

  const handleAdvanceCheckpoint = async (cp: CheckpointSummary) => {
    setLoading(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const nextCursor = `${cp.cursorToken}-v${cp.version + 1}`;
      const res = await fetch(API_BASE, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          id: cp.id,
          expectedVersion: cp.version,
          cursorToken: nextCursor,
          status: "SYNCED",
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error?.message ?? "Failed to update checkpoint.");
      }
      setStatusMessage(
        `Advanced checkpoint ${cp.id} to version ${json.checkpoint?.version}.`,
      );
      await loadCheckpoints();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to update checkpoint.",
      );
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteCheckpoint = async (cp: CheckpointSummary) => {
    setLoading(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const params = new URLSearchParams({ teamId, id: cp.id });
      const res = await fetch(`${API_BASE}?${params.toString()}`, {
        method: "DELETE",
        headers: { accept: "application/json" },
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error?.message ?? "Failed to delete checkpoint.");
      }
      setStatusMessage(`Deleted checkpoint ${cp.id}.`);
      await loadCheckpoints();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to delete checkpoint.",
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="space-y-6 rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            R24 Hybrid Lexical-Vector Search Adapter
          </h2>
          <p className="text-sm text-slate-500">
            BM25 + int8 Quantized ANN Reciprocal Rank Fusion with R22 ACL
            pre-filtering for team <span className="font-mono">{teamId}</span>
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadCheckpoints()}
          disabled={loading}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Refresh Checkpoints
        </button>
      </header>

      {errorMessage && (
        <div
          role="alert"
          className="rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700"
        >
          {errorMessage}
        </div>
      )}

      {statusMessage && (
        <div
          role="status"
          className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-700"
        >
          {statusMessage}
        </div>
      )}

      <form onSubmit={handleRunSearch} className="space-y-3">
        <label
          htmlFor="hybrid-search-query"
          className="block text-sm font-medium text-slate-700"
        >
          Hybrid Search Query
        </label>
        <div className="flex flex-wrap gap-2">
          <input
            id="hybrid-search-query"
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search indexed documents (BM25 + quantized ANN RRF)..."
            className="min-w-[240px] flex-1 rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-slate-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={loading || !query.trim()}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {loading ? "Searching..." : "Run Hybrid Search"}
          </button>
        </div>
      </form>

      {hits.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Ranked Results ({hits.length})</span>
            <span>R22 ACL Filtered: {aclFilteredCount}</span>
          </div>
          <ul className="divide-y divide-slate-100 rounded-md border border-slate-200">
            {hits.map((hit) => (
              <li key={hit.docId} className="p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-slate-900">
                    {hit.title}
                  </span>
                  <span className="font-mono text-xs text-slate-600">
                    RRF: {hit.rrfScore.toFixed(4)} | BM25:{" "}
                    {hit.lexicalScore.toFixed(3)} | ANN:{" "}
                    {hit.vectorScore.toFixed(3)}
                  </span>
                </div>
                <p className="mt-1 text-sm text-slate-600">{hit.snippet}</p>
              </li>
            ))}
          </ul>
        </div>
      )}

      <form
        onSubmit={handleCreateCheckpoint}
        className="space-y-3 rounded-md border border-slate-200 bg-slate-50 p-4"
      >
        <h3 className="text-sm font-semibold text-slate-800">
          Sync New Search Checkpoint
        </h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <input
            type="text"
            value={indexName}
            onChange={(e) => setIndexName(e.target.value)}
            placeholder="Index name (e.g. docs-primary)"
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm"
            required
          />
          <input
            type="text"
            value={cursorToken}
            onChange={(e) => setCursorToken(e.target.value)}
            placeholder="Monotonic cursor token"
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm"
            required
          />
          <input
            type="text"
            value={docTitle}
            onChange={(e) => setDocTitle(e.target.value)}
            placeholder="Document title"
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm"
            required
          />
          <input
            type="text"
            value={docContent}
            onChange={(e) => setDocContent(e.target.value)}
            placeholder="Document content"
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm"
            required
          />
        </div>
        <button
          type="submit"
          disabled={loading}
          className="rounded-md bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
        >
          Create Sync Checkpoint
        </button>
      </form>

      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-slate-800">
          Sync Checkpoints ({checkpoints.length})
        </h3>
        {checkpoints.length === 0 ? (
          <p className="text-sm text-slate-500">
            No search sync checkpoints recorded yet.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100 rounded-md border border-slate-200">
            {checkpoints.map((cp) => (
              <li
                key={cp.id}
                className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm"
              >
                <div>
                  <div className="font-medium text-slate-900">
                    {cp.indexName}{" "}
                    <span className="ml-1 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-700">
                      v{cp.version}
                    </span>
                  </div>
                  <div className="font-mono text-xs text-slate-500">
                    cursor: {cp.cursorToken} | docs: {cp.indexedDocCount} |
                    status: {cp.status}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleAdvanceCheckpoint(cp)}
                    disabled={loading}
                    className="rounded border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Advance Cursor
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteCheckpoint(cp)}
                    disabled={loading}
                    className="rounded border border-red-200 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
                  >
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

export default HybridSearchPanel;
