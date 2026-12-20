"use client";

import React, { useCallback, useEffect, useState } from "react";
import type {
  GraphEdge,
  GraphSyncEntityRecord,
  GraphSyncStatus,
} from "@/lib/graph-rag/types";
import { GRAPH_SYNC_STATUSES } from "@/lib/graph-rag/types";

type PanelState = "loading" | "empty" | "error" | "degraded" | "success";

interface ListResponsePayload {
  featureId: string;
  items: GraphSyncEntityRecord[];
  total: number;
  degraded: boolean;
  error?: { code?: string; message?: string };
}

interface MutationErrorPayload {
  error?: { code?: string; message?: string };
}

const API_BASE = "/api/v2/docusend_papermaker/graph-rag";

function parseEdgesInput(raw: string): GraphEdge[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    const parsed: unknown = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) {
      throw new Error("Edges JSON must be an array.");
    }
    return parsed as GraphEdge[];
  }

  return trimmed
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [nodesPart, relationPart] = line.split(":");
      const [from, to] = (nodesPart ?? "").split("->").map((s) => s.trim());
      const relation = (relationPart ?? "RELATED_TO").trim();
      if (!from || !to) {
        throw new Error(
          `Invalid edge format "${line}". Use "nodeA -> nodeB : RELATION".`,
        );
      }
      return { from, to, relation };
    });
}

function generateIdempotencyKey(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return `gse-${crypto.randomUUID()}`;
  }
  return `gse-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function GraphRagPanel({ teamId }: { teamId: string }) {
  const [items, setItems] = useState<GraphSyncEntityRecord[]>([]);
  const [panelState, setPanelState] = useState<PanelState>("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isDegraded, setIsDegraded] = useState(false);

  const [entityKey, setEntityKey] = useState("");
  const [entityType, setEntityType] = useState("DOCUMENT");
  const [hopDepth, setHopDepth] = useState(2);
  const [edgesText, setEdgesText] = useState(
    "doc:root -> clause:nda : CONTAINS\nclause:nda -> party:acme : REFERENCES",
  );
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const fetchEntities = useCallback(async () => {
    setPanelState("loading");
    setErrorMessage(null);
    try {
      const res = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          credentials: "include",
          cache: "no-store",
          headers: { Accept: "application/json" },
        },
      );
      const data = (await res.json()) as ListResponsePayload;
      if (!res.ok) {
        setErrorMessage(
          data.error?.message ??
            `Failed to load GraphRAG entities (${res.status}).`,
        );
        setPanelState("error");
        return;
      }

      const nextItems = Array.isArray(data.items) ? data.items : [];
      setItems(nextItems);
      setIsDegraded(Boolean(data.degraded));

      if (data.degraded) {
        setPanelState("degraded");
      } else if (nextItems.length === 0) {
        setPanelState("empty");
      } else {
        setPanelState("success");
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Network error loading GraphRAG.",
      );
      setPanelState("error");
    }
  }, [teamId]);

  useEffect(() => {
    void fetchEntities();
  }, [fetchEntities]);

  const handleCreate = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!entityKey.trim()) {
      setErrorMessage("Entity key is required.");
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);
    try {
      const edgesJson = parseEdgesInput(edgesText);
      const res = await fetch(API_BASE, {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          teamId,
          idempotencyKey: generateIdempotencyKey(),
          entityKey: entityKey.trim(),
          entityType: entityType.trim() || "DOCUMENT",
          edgesJson,
          hopDepth,
          status: "INDEXED",
          payloadJson: { source: "GraphRagPanel" },
        }),
      });

      const payload = (await res.json()) as MutationErrorPayload;
      if (!res.ok) {
        setErrorMessage(
          payload.error?.message ?? `Create failed with status ${res.status}.`,
        );
        return;
      }

      setEntityKey("");
      await fetchEntities();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to create graph entity.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleStatusChange = async (
    entity: GraphSyncEntityRecord,
    nextStatus: GraphSyncStatus,
  ) => {
    setBusyId(entity.id);
    setErrorMessage(null);
    try {
      const res = await fetch(API_BASE, {
        method: "PATCH",
        credentials: "include",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          teamId,
          id: entity.id,
          expectedVersion: entity.version,
          status: nextStatus,
        }),
      });

      const payload = (await res.json()) as MutationErrorPayload;
      if (!res.ok) {
        setErrorMessage(
          payload.error?.message ??
            `Status update failed with status ${res.status}.`,
        );
        return;
      }

      await fetchEntities();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to update entity status.",
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (entity: GraphSyncEntityRecord) => {
    setBusyId(entity.id);
    setErrorMessage(null);
    try {
      const res = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(entity.id)}`,
        {
          method: "DELETE",
          credentials: "include",
          cache: "no-store",
          headers: { Accept: "application/json" },
        },
      );

      const payload = (await res.json()) as MutationErrorPayload;
      if (!res.ok) {
        setErrorMessage(
          payload.error?.message ?? `Delete failed with status ${res.status}.`,
        );
        return;
      }

      await fetchEntities();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to delete graph entity.",
      );
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section
      className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm"
      data-feature-id="R35-F28"
      data-panel-state={panelState}
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            LightRAG Multi-Hop Context Enrichment
          </h2>
          <p className="text-xs text-slate-500">
            Feature R35-F28 &middot; Team {teamId}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void fetchEntities()}
          disabled={panelState === "loading"}
          className="rounded-md border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
        >
          Refresh
        </button>
      </div>

      {isDegraded && (
        <div
          role="status"
          className="mb-4 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
        >
          Degraded mode active: one or more LightRAG sync entities are degraded
          or the tenant circuit breaker is open.
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="mb-4 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800"
        >
          {errorMessage}
        </div>
      )}

      <form
        onSubmit={(e) => void handleCreate(e)}
        className="mb-6 grid gap-3 rounded-md border border-slate-200 bg-slate-50 p-4"
      >
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="flex flex-col gap-1 text-xs font-medium text-slate-700">
            Entity Key
            <input
              type="text"
              value={entityKey}
              onChange={(e) => setEntityKey(e.target.value)}
              placeholder="doc:root"
              className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
              required
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-slate-700">
            Entity Type
            <input
              type="text"
              value={entityType}
              onChange={(e) => setEntityType(e.target.value)}
              placeholder="DOCUMENT"
              className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-slate-700">
            Hop Depth (1-6)
            <input
              type="number"
              min={1}
              max={6}
              value={hopDepth}
              onChange={(e) => setHopDepth(Number(e.target.value) || 2)}
              className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
            />
          </label>
        </div>

        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700">
          DAG Edges (one per line: from -&gt; to : RELATION)
          <textarea
            rows={3}
            value={edgesText}
            onChange={(e) => setEdgesText(e.target.value)}
            className="rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900"
          />
        </label>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={submitting}
            className="rounded-md bg-slate-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? "Indexing..." : "Add Graph Sync Entity"}
          </button>
        </div>
      </form>

      {panelState === "loading" && (
        <p className="py-6 text-center text-sm text-slate-500">
          Loading LightRAG graph entities...
        </p>
      )}

      {panelState === "empty" && (
        <p className="py-6 text-center text-sm text-slate-500">
          No graph sync entities indexed for this team yet.
        </p>
      )}

      {(panelState === "success" || panelState === "degraded") &&
        items.length > 0 && (
          <ul className="divide-y divide-slate-200 rounded-md border border-slate-200">
            {items.map((item) => {
              const isBusy = busyId === item.id;
              return (
                <li
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-3 p-3.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-semibold text-slate-900">
                        {item.entityKey}
                      </span>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">
                        {item.entityType}
                      </span>
                      <span className="text-xs text-slate-500">
                        v{item.version} &middot; {item.hopDepth}-hop &middot;{" "}
                        {item.edgesJson.length} edges &middot; p95{" "}
                        {item.queryP95Ms}ms
                      </span>
                    </div>
                    <p className="mt-1 truncate font-mono text-[11px] text-slate-400">
                      checksum: {item.auditChecksum.slice(0, 16)}...
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <select
                      aria-label={`Status for ${item.entityKey}`}
                      value={item.status}
                      disabled={isBusy}
                      onChange={(e) =>
                        void handleStatusChange(
                          item,
                          e.target.value as GraphSyncStatus,
                        )
                      }
                      className="rounded border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-800"
                    >
                      {GRAPH_SYNC_STATUSES.map((status) => (
                        <option key={status} value={status}>
                          {status}
                        </option>
                      ))}
                    </select>

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleDelete(item)}
                      className="rounded border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-100 disabled:opacity-50"
                    >
                      Delete
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
    </section>
  );
}

export default GraphRagPanel;
