"use client";

import React, { useCallback, useEffect, useState } from "react";
import type {
  AttachmentSourceType,
  OcrEngineTier,
  OcrExtractionJobRecord,
  OcrJobStatus,
} from "@/lib/ocr-ingest/types";

const API_ENDPOINT = "/api/v2/docusend_papermaker/ocr-ingest";

type PanelState = "loading" | "empty" | "error" | "degraded" | "success";

interface OcrJobsResponse {
  featureId: string;
  jobs?: OcrExtractionJobRecord[];
  degraded?: boolean;
  error?: { code?: string; message?: string };
}

interface OcrJobMutationResponse {
  featureId: string;
  job?: OcrExtractionJobRecord;
  degraded?: boolean;
  idempotentReplay?: boolean;
  deleted?: boolean;
  error?: { code?: string; message?: string };
}

function createIdempotencyKey(documentId: string): string {
  const rand =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().slice(0, 12)
      : Math.random().toString(36).slice(2, 14);
  return `ocr-${documentId.slice(0, 24)}-${rand}`;
}

export function OcrIngestPanel({ teamId }: { teamId: string }) {
  const [jobs, setJobs] = useState<OcrExtractionJobRecord[]>([]);
  const [panelState, setPanelState] = useState<PanelState>("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [busyJobId, setBusyJobId] = useState<string | null>(null);

  const [documentId, setDocumentId] = useState("");
  const [filename, setFilename] = useState("");
  const [pageCount, setPageCount] = useState(1);
  const [sourceType, setSourceType] =
    useState<AttachmentSourceType>("DIRECT_UPLOAD");
  const [hasHandwriting, setHasHandwriting] = useState(false);
  const [hasComplexTables, setHasComplexTables] = useState(false);
  const [isLowScanDpi, setIsLowScanDpi] = useState(false);

  const deriveState = useCallback(
    (
      nextJobs: OcrExtractionJobRecord[],
      serverDegraded = false,
    ): PanelState => {
      if (serverDegraded || nextJobs.some((job) => job.status === "DEGRADED")) {
        return "degraded";
      }
      if (nextJobs.length === 0) {
        return "empty";
      }
      return "success";
    },
    [],
  );

  const fetchJobs = useCallback(async () => {
    setPanelState("loading");
    setErrorMessage(null);
    try {
      const response = await fetch(
        `${API_ENDPOINT}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          credentials: "include",
          cache: "no-store",
          headers: { Accept: "application/json" },
        },
      );
      const data = (await response.json()) as OcrJobsResponse;
      if (!response.ok) {
        setErrorMessage(
          data.error?.message ?? `Failed to load OCR jobs (${response.status})`,
        );
        setPanelState("error");
        return;
      }
      const nextJobs = data.jobs ?? [];
      setJobs(nextJobs);
      setPanelState(deriveState(nextJobs, Boolean(data.degraded)));
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Network error while loading OCR ingestion jobs.",
      );
      setPanelState("error");
    }
  }, [teamId, deriveState]);

  useEffect(() => {
    if (teamId) {
      void fetchJobs();
    }
  }, [teamId, fetchJobs]);

  const handleCreateJob = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!documentId.trim() || !filename.trim()) {
      setErrorMessage("Document ID and filename are required.");
      return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);
    try {
      const response = await fetch(API_ENDPOINT, {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          teamId,
          idempotencyKey: createIdempotencyKey(documentId.trim()),
          documentId: documentId.trim(),
          filename: filename.trim(),
          pageCount: Math.max(1, Number(pageCount) || 1),
          sourceType,
          hasHandwriting,
          hasComplexTables,
          isLowScanDpi,
        }),
      });
      const data = (await response.json()) as OcrJobMutationResponse;
      if (!response.ok || !data.job) {
        setErrorMessage(
          data.error?.message ?? `Create failed (${response.status})`,
        );
        setPanelState("error");
        return;
      }

      const nextJobs = [
        data.job,
        ...jobs.filter((item) => item.id !== data.job?.id),
      ];
      setJobs(nextJobs);
      setDocumentId("");
      setFilename("");
      setPageCount(1);
      setHasHandwriting(false);
      setHasComplexTables(false);
      setIsLowScanDpi(false);
      setPanelState(deriveState(nextJobs, Boolean(data.degraded)));
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Network error while creating OCR job.",
      );
      setPanelState("error");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleUpdateStatus = async (
    job: OcrExtractionJobRecord,
    nextStatus: OcrJobStatus,
    nextTier?: OcrEngineTier,
  ) => {
    setBusyJobId(job.id);
    setErrorMessage(null);
    try {
      const response = await fetch(API_ENDPOINT, {
        method: "PATCH",
        credentials: "include",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          teamId,
          id: job.id,
          expectedVersion: job.version,
          status: nextStatus,
          ...(nextTier ? { engineTier: nextTier } : {}),
        }),
      });
      const data = (await response.json()) as OcrJobMutationResponse;
      if (!response.ok || !data.job) {
        setErrorMessage(
          data.error?.message ?? `Status update failed (${response.status})`,
        );
        if (response.status === 409) {
          await fetchJobs();
        }
        return;
      }

      const nextJobs = jobs.map((item) =>
        item.id === data.job?.id ? data.job : item,
      );
      setJobs(nextJobs);
      setPanelState(deriveState(nextJobs));
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Network error while updating OCR job status.",
      );
    } finally {
      setBusyJobId(null);
    }
  };

  const handleDeleteJob = async (job: OcrExtractionJobRecord) => {
    setBusyJobId(job.id);
    setErrorMessage(null);
    try {
      const response = await fetch(
        `${API_ENDPOINT}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(job.id)}`,
        {
          method: "DELETE",
          credentials: "include",
          cache: "no-store",
          headers: { Accept: "application/json" },
        },
      );
      const data = (await response.json()) as OcrJobMutationResponse;
      if (!response.ok) {
        setErrorMessage(
          data.error?.message ?? `Delete failed (${response.status})`,
        );
        return;
      }
      const nextJobs = jobs.filter((item) => item.id !== job.id);
      setJobs(nextJobs);
      setPanelState(deriveState(nextJobs));
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Network error while deleting OCR job.",
      );
    } finally {
      setBusyJobId(null);
    }
  };

  return (
    <section
      aria-label="R35-F30 Neural OCR & Attachment Ingestion"
      className="space-y-6 rounded-lg border border-gray-200 bg-white p-6 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">
            Neural OCR &amp; Attachment Ingestion (R35-F30)
          </h2>
          <p className="text-sm text-gray-600">
            Confidence-routed multi-tier extraction across Tesseract CPU, Surya
            Fast, PaddleOCR, and MiniCPM-V.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void fetchJobs()}
          disabled={panelState === "loading"}
          className="rounded-md border border-gray-300 px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
        >
          Refresh
        </button>
      </div>

      {panelState === "degraded" && (
        <div
          role="status"
          className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
        >
          <strong>Degraded Mode Active:</strong> One or more OCR jobs fell back
          to CPU extraction (TESSERACT_CPU) due to neural OCR circuit-breaker
          protection.
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800"
        >
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={() => void fetchJobs()}
            className="rounded border border-red-400 px-2 py-1 text-xs font-medium text-red-800 hover:bg-red-100"
          >
            Retry
          </button>
        </div>
      )}

      <form
        onSubmit={(e) => void handleCreateJob(e)}
        className="grid grid-cols-1 gap-3 rounded-md border border-gray-100 bg-gray-50 p-4 md:grid-cols-4"
      >
        <input
          type="text"
          value={documentId}
          onChange={(e) => setDocumentId(e.target.value)}
          placeholder="Document ID (e.g. doc_123)"
          required
          className="rounded-md border border-gray-300 bg-white px-3 py-2 text-sm"
        />
        <input
          type="text"
          value={filename}
          onChange={(e) => setFilename(e.target.value)}
          placeholder="Attachment filename (e.g. invoice.pdf)"
          required
          className="rounded-md border border-gray-300 bg-white px-3 py-2 text-sm"
        />
        <input
          type="number"
          min={1}
          max={2000}
          value={pageCount}
          onChange={(e) => setPageCount(Number(e.target.value))}
          aria-label="Page count"
          className="rounded-md border border-gray-300 bg-white px-3 py-2 text-sm"
        />
        <select
          value={sourceType}
          onChange={(e) =>
            setSourceType(e.target.value as AttachmentSourceType)
          }
          aria-label="Attachment source"
          className="rounded-md border border-gray-300 bg-white px-3 py-2 text-sm"
        >
          <option value="DIRECT_UPLOAD">Direct Upload</option>
          <option value="EMAIL_ATTACHMENT">Email Attachment</option>
          <option value="WEBHOOK_INGEST">Webhook Ingest</option>
          <option value="S3_SYNC">S3 Sync</option>
        </select>

        <div className="flex flex-wrap items-center gap-4 text-xs text-gray-700 md:col-span-3">
          <label className="inline-flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={hasHandwriting}
              onChange={(e) => setHasHandwriting(e.target.checked)}
            />
            Handwriting (MiniCPM-V)
          </label>
          <label className="inline-flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={hasComplexTables}
              onChange={(e) => setHasComplexTables(e.target.checked)}
            />
            Complex Tables (PaddleOCR)
          </label>
          <label className="inline-flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={isLowScanDpi}
              onChange={(e) => setIsLowScanDpi(e.target.checked)}
            />
            Low Scan DPI (Surya Fast)
          </label>
        </div>

        <button
          type="submit"
          disabled={isSubmitting}
          className="rounded-md bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800 disabled:opacity-50"
        >
          {isSubmitting ? "Ingesting..." : "Ingest Attachment"}
        </button>
      </form>

      {panelState === "loading" && (
        <div
          data-testid="ocr-ingest-loading"
          className="py-8 text-center text-sm text-gray-500"
        >
          Loading OCR extraction jobs...
        </div>
      )}

      {panelState === "empty" && (
        <div
          data-testid="ocr-ingest-empty"
          className="rounded-md border border-dashed border-gray-300 py-8 text-center text-sm text-gray-500"
        >
          No OCR extraction jobs found for this team. Submit an attachment above
          to start ingestion.
        </div>
      )}

      {jobs.length > 0 && (
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200 text-left text-sm">
            <thead className="bg-gray-50 text-xs uppercase text-gray-500">
              <tr>
                <th className="px-3 py-2">Document</th>
                <th className="px-3 py-2">Engine Tier</th>
                <th className="px-3 py-2">Metrics</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Version</th>
                <th className="px-3 py-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {jobs.map((job) => {
                const isBusy = busyJobId === job.id;
                return (
                  <tr key={job.id}>
                    <td className="px-3 py-2">
                      <div className="font-medium text-gray-900">
                        {job.documentId}
                      </div>
                      <div className="text-xs text-gray-500">
                        {job.payloadJson?.filename ?? "attachment"} (
                        {job.pageCount}p)
                      </div>
                    </td>
                    <td className="px-3 py-2 font-mono text-xs">
                      {job.engineTier}
                    </td>
                    <td className="px-3 py-2 text-xs text-gray-700">
                      {(job.confidenceScore * 100).toFixed(1)}% &middot;{" "}
                      {job.msPerPage} ms/p
                    </td>
                    <td className="px-3 py-2">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                          job.status === "COMPLETED"
                            ? "bg-green-100 text-green-800"
                            : job.status === "DEGRADED"
                              ? "bg-amber-100 text-amber-800"
                              : job.status === "FAILED"
                                ? "bg-red-100 text-red-800"
                                : "bg-blue-100 text-blue-800"
                        }`}
                      >
                        {job.status}
                      </span>
                    </td>
                    <td className="px-3 py-2 font-mono text-xs">
                      v{job.version}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          aria-label={`Update status for ${job.documentId}`}
                          value={job.status}
                          disabled={isBusy}
                          onChange={(e) =>
                            void handleUpdateStatus(
                              job,
                              e.target.value as OcrJobStatus,
                            )
                          }
                          className="rounded border border-gray-300 bg-white px-2 py-1 text-xs"
                        >
                          <option value="QUEUED">QUEUED</option>
                          <option value="PROCESSING">PROCESSING</option>
                          <option value="COMPLETED">COMPLETED</option>
                          <option value="DEGRADED">DEGRADED</option>
                          <option value="FAILED">FAILED</option>
                        </select>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDeleteJob(job)}
                          className="rounded border border-red-200 px-2 py-1 text-xs text-red-700 hover:bg-red-50 disabled:opacity-50"
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export default OcrIngestPanel;
