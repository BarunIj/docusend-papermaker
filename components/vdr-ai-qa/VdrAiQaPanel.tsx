"use client";

import React, { useCallback, useEffect, useState } from "react";

interface VdrAiQaItem {
  id: string;
  dataroomId: string;
  question: string;
  answerText: string;
  citationCount: number;
  degradedMode: boolean;
  status: string;
  version: number;
}

export interface VdrAiQaPanelProps {
  teamId: string;
  apiBase?: string;
}

export function VdrAiQaPanel({
  teamId,
  apiBase = "/api/v2/docusend_papermaker/vdr-ai-qa",
}: VdrAiQaPanelProps) {
  const [items, setItems] = useState<VdrAiQaItem[]>([]);
  const [dataroomId, setDataroomId] = useState("vdr_series_a");
  const [question, setQuestion] = useState("");
  const [allowedDocId, setAllowedDocId] = useState("doc_cap_table");
  const [snippet, setSnippet] = useState(
    "Liquidation preference is 1x non-participating.",
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `${apiBase}?teamId=${encodeURIComponent(teamId)}`,
        {
          credentials: "include",
        },
      );
      const json = await res.json();
      if (!res.ok)
        throw new Error(json?.error?.message ?? "Failed to load queries");
      setItems(Array.isArray(json.data) ? json.data : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unexpected error");
    } finally {
      setLoading(false);
    }
  }, [apiBase, teamId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const res = await fetch(`${apiBase}?teamId=${encodeURIComponent(teamId)}`, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        dataroomId,
        question,
        allowedDocumentIds: [allowedDocId],
        candidateChunks: [
          {
            documentId: allowedDocId,
            pageNumber: 1,
            snippet,
            lexicalRank: 1,
            vectorRank: 1,
          },
        ],
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      setError(json?.error?.message ?? "Failed to run citation-locked Q&A");
      return;
    }
    setQuestion("");
    await load();
  }

  async function onArchive(item: VdrAiQaItem) {
    const res = await fetch(`${apiBase}?teamId=${encodeURIComponent(teamId)}`, {
      method: "PATCH",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: item.id,
        expectedVersion: item.version,
        status: "ARCHIVED",
      }),
    });
    if (!res.ok) {
      const json = await res.json();
      setError(json?.error?.message ?? "Failed to archive query");
      return;
    }
    await load();
  }

  async function onDelete(id: string) {
    const res = await fetch(
      `${apiBase}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(id)}`,
      { method: "DELETE", credentials: "include" },
    );
    if (!res.ok) {
      const json = await res.json();
      setError(json?.error?.message ?? "Failed to delete query");
      return;
    }
    await load();
  }

  return (
    <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-5">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-slate-900">
          R35-F06 Citation-Locked VDR AI Q&amp;A
        </h2>
        <button
          type="button"
          onClick={() => void load()}
          className="rounded border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700"
        >
          Refresh
        </button>
      </div>
      {error && (
        <p role="alert" className="rounded bg-red-50 p-2 text-sm text-red-700">
          {error}
        </p>
      )}
      <form onSubmit={onSubmit} className="grid gap-3 md:grid-cols-2">
        <input
          value={dataroomId}
          onChange={(e) => setDataroomId(e.target.value)}
          placeholder="Dataroom ID"
          className="rounded border border-slate-300 px-3 py-1.5 text-sm"
        />
        <input
          value={allowedDocId}
          onChange={(e) => setAllowedDocId(e.target.value)}
          placeholder="Authorized Document ID"
          className="rounded border border-slate-300 px-3 py-1.5 text-sm"
        />
        <input
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Ask a citation-locked VDR question..."
          required
          className="rounded border border-slate-300 px-3 py-1.5 text-sm md:col-span-2"
        />
        <input
          value={snippet}
          onChange={(e) => setSnippet(e.target.value)}
          placeholder="Grounded document snippet"
          className="rounded border border-slate-300 px-3 py-1.5 text-sm md:col-span-2"
        />
        <button
          type="submit"
          className="w-fit rounded bg-slate-900 px-4 py-1.5 text-sm font-medium text-white"
        >
          Run Grounded Q&amp;A
        </button>
      </form>
      {loading ? (
        <p className="text-sm text-slate-500">Loading queries...</p>
      ) : (
        <ul className="divide-y divide-slate-200">
          {items.map((item) => (
            <li
              key={item.id}
              className="flex items-start justify-between gap-4 py-3"
            >
              <div className="space-y-1">
                <p className="text-sm font-medium text-slate-900">
                  {item.question}
                </p>
                <p className="text-xs text-slate-600">{item.answerText}</p>
                <p className="text-xs text-slate-500">
                  Status: {item.status} · Citations: {item.citationCount} · v
                  {item.version}
                </p>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => void onArchive(item)}
                  className="rounded border border-slate-300 px-2 py-1 text-xs"
                >
                  Archive
                </button>
                <button
                  type="button"
                  onClick={() => void onDelete(item.id)}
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

export default VdrAiQaPanel;
