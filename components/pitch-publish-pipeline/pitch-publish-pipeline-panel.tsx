"use client";

import React, { useCallback, useEffect, useState } from "react";

interface RevisionEntry {
  revision: number;
  revisionId: string;
  bundleChecksumHex: string;
  title: string;
  teaserSummary: string;
  sourceTool: string;
  action: "INITIAL_PUBLISH" | "ATOMIC_SWAP" | "ROLLBACK";
  publishedBy: string;
  publishedAt: string;
  restoredFromRevision?: number;
}

interface PipelineItem {
  id: string;
  teamId: string;
  dataroomId: string;
  linkSlug: string;
  title: string;
  sourceTool: string;
  status: string;
  activeRevision: number;
  bundleChecksumHex: string;
  teaserSummary: string;
  revisionHistoryJson: RevisionEntry[];
  version: number;
  updatedAt: string;
}

interface ListResponse {
  pipelines: PipelineItem[];
  degraded: boolean;
  rateLimitRemaining: number;
}

const API_BASE = "/api/v2/docusend_papermaker/pitch-publish-pipeline";

export function PitchPublishPipelinePanel({ teamId }: { teamId: string }) {
  const [pipelines, setPipelines] = useState<PipelineItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [degraded, setDegraded] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);

  const [dataroomId, setDataroomId] = useState("");
  const [title, setTitle] = useState("");
  const [linkSlug, setLinkSlug] = useState("");
  const [sourceTool, setSourceTool] = useState("PRESENTON");
  const [bundlePayload, setBundlePayload] = useState("");
  const [teaserHighlight, setTeaserHighlight] = useState("");

  const [swapTargetId, setSwapTargetId] = useState<string | null>(null);
  const [swapPayload, setSwapPayload] = useState("");

  const loadPipelines = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          headers: { accept: "application/json" },
          cache: "no-store",
        },
      );
      const data = await response.json();
      if (!response.ok) {
        setError(data?.error?.message ?? `Failed to load (${response.status})`);
        return;
      }
      const typed = data as ListResponse;
      setPipelines(Array.isArray(typed.pipelines) ? typed.pipelines : []);
      setDegraded(Boolean(typed.degraded));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to fetch pipelines.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadPipelines();
  }, [loadPipelines]);

  async function handlePublish(event: React.FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(API_BASE, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          teamId,
          dataroomId: dataroomId.trim(),
          title: title.trim(),
          linkSlug: linkSlug.trim() || undefined,
          sourceTool,
          bundlePayload,
          teaserHighlight: teaserHighlight.trim() || undefined,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        setError(data?.error?.message ?? `Publish failed (${response.status})`);
        return;
      }
      setSuccessMessage(
        `Published "${data.pipeline.title}" at slug /${data.pipeline.linkSlug} (Rev ${data.pipeline.activeRevision}).`,
      );
      setTitle("");
      setLinkSlug("");
      setBundlePayload("");
      setTeaserHighlight("");
      await loadPipelines();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Publish request failed.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleAtomicSwap(pipeline: PipelineItem) {
    if (!swapPayload.trim()) {
      setError("Enter a new bundle payload before swapping revision.");
      return;
    }
    setSubmitting(true);
    setError(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(API_BASE, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          action: "ATOMIC_SWAP",
          teamId,
          pipelineId: pipeline.id,
          expectedVersion: pipeline.version,
          bundlePayload: swapPayload,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        setError(data?.error?.message ?? `Swap failed (${response.status})`);
        return;
      }
      setSuccessMessage(
        `Atomically swapped /${data.pipeline.linkSlug} to Rev ${data.pipeline.activeRevision} (slug preserved).`,
      );
      setSwapTargetId(null);
      setSwapPayload("");
      await loadPipelines();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Atomic swap failed.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRollback(
    pipeline: PipelineItem,
    targetRevision: number,
  ) {
    setSubmitting(true);
    setError(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(API_BASE, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          action: "ROLLBACK",
          teamId,
          pipelineId: pipeline.id,
          expectedVersion: pipeline.version,
          targetRevision,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        setError(
          data?.error?.message ?? `Rollback failed (${response.status})`,
        );
        return;
      }
      setSuccessMessage(
        `Rolled back /${data.pipeline.linkSlug} to verified Rev ${targetRevision} (now Rev ${data.pipeline.activeRevision}).`,
      );
      await loadPipelines();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Rollback failed.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDelete(pipeline: PipelineItem) {
    setSubmitting(true);
    setError(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}&pipelineId=${encodeURIComponent(pipeline.id)}&expectedVersion=${pipeline.version}`,
        {
          method: "DELETE",
          headers: { accept: "application/json" },
        },
      );
      const data = await response.json();
      if (!response.ok) {
        setError(data?.error?.message ?? `Delete failed (${response.status})`);
        return;
      }
      setSuccessMessage(
        `Deleted pipeline /${pipeline.linkSlug} (purged ${data.purgedUsageEvents} usage event(s)).`,
      );
      await loadPipelines();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section
      aria-label="Automated Pitch-to-Room Publish Pipeline"
      className="space-y-6 rounded-lg border border-slate-200 bg-white p-6 shadow-sm"
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Pitch-to-Room Publish Pipeline
          </h2>
          <p className="text-sm text-slate-600">
            Publish pitch decks to rooms with immutable slugs, SHA-256
            checksums, atomic revision swaps, and verified rollbacks.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadPipelines()}
          disabled={loading}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Refresh
        </button>
      </div>

      {degraded && (
        <div
          role="status"
          className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          Degraded mode is active for this tenant. Upstream retries are being
          throttled while preserving existing published revisions.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-md border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900"
        >
          {error}
        </div>
      )}

      {successMessage && (
        <div
          role="status"
          className="rounded-md border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
        >
          {successMessage}
        </div>
      )}

      <form
        onSubmit={handlePublish}
        className="grid grid-cols-1 gap-3 rounded-md border border-slate-200 bg-slate-50 p-4 md:grid-cols-2"
      >
        <input
          required
          value={dataroomId}
          onChange={(e) => setDataroomId(e.target.value)}
          placeholder="Dataroom ID"
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
        />
        <input
          required
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Deck title"
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
        />
        <input
          value={linkSlug}
          onChange={(e) => setLinkSlug(e.target.value)}
          placeholder="Immutable slug (optional, e.g. series-a-deck)"
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
        />
        <select
          value={sourceTool}
          onChange={(e) => setSourceTool(e.target.value)}
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
        >
          <option value="PRESENTON">PRESENTON</option>
          <option value="SLIDES_AI">SLIDES_AI</option>
          <option value="PPTX_IMPORT">PPTX_IMPORT</option>
          <option value="FIGMA_DECK">FIGMA_DECK</option>
          <option value="API">API</option>
        </select>
        <input
          value={teaserHighlight}
          onChange={(e) => setTeaserHighlight(e.target.value)}
          placeholder="R38 teaser highlight (optional)"
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm md:col-span-2"
        />
        <textarea
          required
          rows={2}
          value={bundlePayload}
          onChange={(e) => setBundlePayload(e.target.value)}
          placeholder="Serialized deck bundle payload (hashed with SHA-256)"
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm md:col-span-2"
        />
        <div className="md:col-span-2">
          <button
            type="submit"
            disabled={submitting}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? "Publishing..." : "Publish Pipeline"}
          </button>
        </div>
      </form>

      {loading ? (
        <p className="text-sm text-slate-500">Loading publish pipelines...</p>
      ) : pipelines.length === 0 ? (
        <div className="rounded-md border border-dashed border-slate-300 p-6 text-center text-sm text-slate-600">
          No pitch-to-room pipelines published yet for this team.
        </div>
      ) : (
        <div className="space-y-4">
          {pipelines.map((pipeline) => {
            const history = Array.isArray(pipeline.revisionHistoryJson)
              ? pipeline.revisionHistoryJson
              : [];
            return (
              <div
                key={pipeline.id}
                className="rounded-md border border-slate-200 p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="font-medium text-slate-900">
                        {pipeline.title}
                      </h3>
                      <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                        {pipeline.status}
                      </span>
                    </div>
                    <p className="mt-1 font-mono text-xs text-slate-600">
                      /{pipeline.linkSlug} · Rev {pipeline.activeRevision} · v
                      {pipeline.version} ·{" "}
                      {pipeline.bundleChecksumHex.slice(0, 12)}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      {pipeline.teaserSummary}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setSwapTargetId(
                          swapTargetId === pipeline.id ? null : pipeline.id,
                        )
                      }
                      className="rounded border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      Atomic Swap
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleDelete(pipeline)}
                      className="rounded border border-red-200 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                    >
                      Delete
                    </button>
                  </div>
                </div>

                {swapTargetId === pipeline.id && (
                  <div className="mt-3 flex flex-col gap-2 rounded bg-slate-50 p-3">
                    <textarea
                      rows={2}
                      value={swapPayload}
                      onChange={(e) => setSwapPayload(e.target.value)}
                      placeholder="New revision bundle payload"
                      className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    />
                    <div>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => void handleAtomicSwap(pipeline)}
                        className="rounded bg-slate-900 px-3 py-1 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                      >
                        Commit Atomic Swap
                      </button>
                    </div>
                  </div>
                )}

                {history.length > 0 && (
                  <div className="mt-3 border-t border-slate-100 pt-2">
                    <p className="mb-1 text-xs font-medium text-slate-700">
                      Revision History
                    </p>
                    <ul className="space-y-1 text-xs text-slate-600">
                      {history.map((rev) => (
                        <li
                          key={rev.revisionId}
                          className="flex flex-wrap items-center justify-between gap-2"
                        >
                          <span className="font-mono">
                            Rev {rev.revision} ({rev.action}) ·{" "}
                            {rev.bundleChecksumHex.slice(0, 12)}
                          </span>
                          {rev.revision !== pipeline.activeRevision && (
                            <button
                              type="button"
                              disabled={submitting}
                              onClick={() =>
                                void handleRollback(pipeline, rev.revision)
                              }
                              className="text-xs font-medium text-indigo-700 hover:underline disabled:opacity-50"
                            >
                              Rollback to Rev {rev.revision}
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
