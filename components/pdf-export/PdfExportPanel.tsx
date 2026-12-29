"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  PDF_EXPORT_FORMATS,
  PDF_EXPORT_STATUSES,
  type PdfExportFormat,
  type PdfExportStatus,
} from "@/lib/pdf-export/types";

interface ExportJobView {
  id: string;
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  templateKey: string;
  format: string;
  artifactSha256: string;
  renderMs: number;
  status: PdfExportStatus;
  version: number;
  auditChecksum: string;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

interface ListResponsePayload {
  featureId: string;
  items: ExportJobView[];
  total: number;
  degraded: boolean;
  error?: { code: string; message: string };
}

interface MutationResponsePayload {
  featureId: string;
  job?: ExportJobView;
  deduplicated?: boolean;
  degraded?: boolean;
  error?: { code: string; message: string };
}

const API_BASE = "/api/v2/docusend_papermaker/pdf-export";

function statusBadgeClass(status: PdfExportStatus): string {
  switch (status) {
    case "COMPLETED":
      return "bg-emerald-100 text-emerald-800 border-emerald-200";
    case "RENDERING":
      return "bg-blue-100 text-blue-800 border-blue-200";
    case "QUEUED":
      return "bg-slate-100 text-slate-800 border-slate-200";
    case "DEGRADED":
      return "bg-amber-100 text-amber-900 border-amber-200";
    case "FAILED":
      return "bg-red-100 text-red-800 border-red-200";
    default:
      return "bg-slate-100 text-slate-800 border-slate-200";
  }
}

export function PdfExportPanel({ teamId }: { teamId: string }) {
  const [jobs, setJobs] = useState<ExportJobView[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [busyJobId, setBusyJobId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [degraded, setDegraded] = useState<boolean>(false);

  const [documentId, setDocumentId] = useState<string>("");
  const [templateKey, setTemplateKey] = useState<string>(
    "branded-executive-v1",
  );
  const [format, setFormat] = useState<PdfExportFormat>("PDF_A");
  const [headingText, setHeadingText] = useState<string>("Executive Report");
  const [primaryColor, setPrimaryColor] = useState<string>("#111827");
  const [idempotencyKey, setIdempotencyKey] = useState<string>("");

  const loadJobs = useCallback(async () => {
    if (!teamId.trim()) {
      setLoading(false);
      setError("A valid teamId is required to load PDF export jobs.");
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}&limit=50`,
        {
          method: "GET",
          credentials: "include",
          cache: "no-store",
        },
      );
      const data = (await response.json()) as ListResponsePayload;
      if (!response.ok) {
        setError(
          data.error?.message ??
            `Failed to load export jobs (HTTP ${response.status}).`,
        );
        return;
      }
      setJobs(data.items ?? []);
      setDegraded(
        Boolean(data.degraded) ||
          (data.items ?? []).some((item) => item.status === "DEGRADED"),
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Network error while loading export jobs.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadJobs();
  }, [loadJobs]);

  async function handleCreateExport(
    event: React.FormEvent<HTMLFormElement>,
  ): Promise<void> {
    event.preventDefault();
    if (!documentId.trim() || !templateKey.trim()) {
      setError("Document ID and Template Key are required.");
      return;
    }

    setSubmitting(true);
    setError(null);
    setNotice(null);

    const effectiveKey =
      idempotencyKey.trim() ||
      `exp-${documentId.trim()}-${Date.now().toString(36)}`;

    try {
      const response = await fetch(API_BASE, {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          teamId,
          idempotencyKey: effectiveKey,
          documentId: documentId.trim(),
          templateKey: templateKey.trim(),
          format,
          locale: "en-US",
          pageSize: "A4",
          orientation: "portrait",
          brand: {
            primaryColor,
            accentColor: "#2563EB",
            fontFamily: "Inter",
          },
          blocks: [
            {
              id: "blk-title",
              kind: "heading",
              content: headingText.trim() || "Branded Document Export",
            },
          ],
        }),
      });

      const data = (await response.json()) as MutationResponsePayload;
      if (!response.ok) {
        setError(
          data.error?.message ??
            `Failed to create export job (HTTP ${response.status}).`,
        );
        return;
      }

      if (data.degraded) {
        setDegraded(true);
        setNotice(
          "Storage is currently degraded. Generated a deterministic digest in degraded mode.",
        );
      } else if (data.deduplicated) {
        setNotice(
          `Idempotent replay matched existing export job ${data.job?.id ?? ""}.`,
        );
      } else {
        setNotice(
          `Created deterministic export job ${data.job?.id ?? ""} (SHA-256 verified).`,
        );
      }

      if (data.job) {
        setJobs((prev) => {
          const exists = prev.some((item) => item.id === data.job!.id);
          if (exists) {
            return prev.map((item) =>
              item.id === data.job!.id ? data.job! : item,
            );
          }
          return [data.job!, ...prev];
        });
      }
      setDocumentId("");
      setIdempotencyKey("");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Network error while creating export job.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleUpdateStatus(
    job: ExportJobView,
    nextStatus: PdfExportStatus,
  ): Promise<void> {
    if (job.status === nextStatus) return;

    setBusyJobId(job.id);
    setError(null);
    setNotice(null);

    try {
      const response = await fetch(API_BASE, {
        method: "PATCH",
        credentials: "include",
        cache: "no-store",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          teamId,
          id: job.id,
          expectedVersion: job.version,
          status: nextStatus,
        }),
      });
      const data = (await response.json()) as MutationResponsePayload;
      if (!response.ok) {
        setError(
          data.error?.message ??
            `Failed to update status (HTTP ${response.status}).`,
        );
        return;
      }

      if (data.job) {
        setJobs((prev) =>
          prev.map((item) => (item.id === data.job!.id ? data.job! : item)),
        );
        setNotice(
          `Updated job ${data.job.id} to ${data.job.status} (v${data.job.version}).`,
        );
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Network error while updating export job.",
      );
    } finally {
      setBusyJobId(null);
    }
  }

  async function handleDeleteJob(job: ExportJobView): Promise<void> {
    setBusyJobId(job.id);
    setError(null);
    setNotice(null);

    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(job.id)}`,
        {
          method: "DELETE",
          credentials: "include",
          cache: "no-store",
        },
      );
      const data = (await response.json()) as {
        deleted?: boolean;
        error?: { code: string; message: string };
      };
      if (!response.ok) {
        setError(
          data.error?.message ??
            `Failed to delete export job (HTTP ${response.status}).`,
        );
        return;
      }

      setJobs((prev) => prev.filter((item) => item.id !== job.id));
      setNotice(`Deleted export job ${job.id}.`);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Network error while deleting export job.",
      );
    } finally {
      setBusyJobId(null);
    }
  }

  return (
    <section
      aria-label="Deterministic PDF & Branded Report Export"
      className="space-y-6 rounded-xl border border-slate-200 bg-white p-6 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Deterministic PDF &amp; Branded Report Export
          </h2>
          <p className="text-sm text-slate-500">
            R35-F24 &middot; Canonical AST SHA-256 artifact digests with
            HMAC-SHA256 audit verification
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadJobs()}
          disabled={loading}
          className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          {loading ? "Refreshing..." : "Refresh"}
        </button>
      </div>

      {degraded && (
        <div
          role="status"
          className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          Degraded mode active: export storage circuit breaker triggered or
          degraded jobs are present. Deterministic digests remain available.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {error}
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
        >
          {notice}
        </div>
      )}

      <form
        onSubmit={(e) => void handleCreateExport(e)}
        className="grid grid-cols-1 gap-4 rounded-lg border border-slate-200 bg-slate-50 p-4 md:grid-cols-2"
      >
        <div>
          <label
            htmlFor="pdf-export-document-id"
            className="block text-xs font-medium text-slate-700"
          >
            Document ID
          </label>
          <input
            id="pdf-export-document-id"
            type="text"
            required
            value={documentId}
            onChange={(e) => setDocumentId(e.target.value)}
            placeholder="doc_quarterly_report_2026"
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
          />
        </div>

        <div>
          <label
            htmlFor="pdf-export-template-key"
            className="block text-xs font-medium text-slate-700"
          >
            Template Key
          </label>
          <input
            id="pdf-export-template-key"
            type="text"
            required
            value={templateKey}
            onChange={(e) => setTemplateKey(e.target.value)}
            placeholder="branded-executive-v1"
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
          />
        </div>

        <div>
          <label
            htmlFor="pdf-export-format"
            className="block text-xs font-medium text-slate-700"
          >
            Export Format
          </label>
          <select
            id="pdf-export-format"
            value={format}
            onChange={(e) => setFormat(e.target.value as PdfExportFormat)}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
          >
            {PDF_EXPORT_FORMATS.map((fmt) => (
              <option key={fmt} value={fmt}>
                {fmt}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor="pdf-export-idempotency-key"
            className="block text-xs font-medium text-slate-700"
          >
            Idempotency Key (optional)
          </label>
          <input
            id="pdf-export-idempotency-key"
            type="text"
            value={idempotencyKey}
            onChange={(e) => setIdempotencyKey(e.target.value)}
            placeholder="Auto-generated if blank"
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
          />
        </div>

        <div>
          <label
            htmlFor="pdf-export-heading"
            className="block text-xs font-medium text-slate-700"
          >
            Report Heading
          </label>
          <input
            id="pdf-export-heading"
            type="text"
            value={headingText}
            onChange={(e) => setHeadingText(e.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
          />
        </div>

        <div>
          <label
            htmlFor="pdf-export-primary-color"
            className="block text-xs font-medium text-slate-700"
          >
            Brand Primary Color
          </label>
          <input
            id="pdf-export-primary-color"
            type="text"
            value={primaryColor}
            onChange={(e) => setPrimaryColor(e.target.value)}
            placeholder="#111827"
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
          />
        </div>

        <div className="md:col-span-2 flex justify-end">
          <button
            type="submit"
            disabled={submitting}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting
              ? "Generating Export..."
              : "Create Deterministic Export"}
          </button>
        </div>
      </form>

      {loading ? (
        <div className="py-8 text-center text-sm text-slate-500">
          Loading deterministic PDF export jobs...
        </div>
      ) : jobs.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 py-10 text-center text-sm text-slate-500">
          No PDF export jobs found for this team yet. Create one above to
          generate a canonical SHA-256 artifact digest.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-3 py-2">Document / Template</th>
                <th className="px-3 py-2">Format</th>
                <th className="px-3 py-2">Artifact SHA-256</th>
                <th className="px-3 py-2">Render</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {jobs.map((job) => {
                const isBusy = busyJobId === job.id;
                return (
                  <tr key={job.id} className="hover:bg-slate-50">
                    <td className="px-3 py-2.5">
                      <div className="font-medium text-slate-900">
                        {job.documentId}
                      </div>
                      <div className="text-xs text-slate-500">
                        {job.templateKey} &middot; v{job.version}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-slate-700">{job.format}</td>
                    <td className="px-3 py-2.5 font-mono text-xs text-slate-600">
                      {job.artifactSha256.slice(0, 16)}&hellip;
                    </td>
                    <td className="px-3 py-2.5 text-slate-700">
                      {job.renderMs} ms
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${statusBadgeClass(job.status)}`}
                      >
                        {job.status}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <div className="inline-flex items-center gap-2">
                        <select
                          aria-label={`Update status for ${job.id}`}
                          value={job.status}
                          disabled={isBusy}
                          onChange={(e) =>
                            void handleUpdateStatus(
                              job,
                              e.target.value as PdfExportStatus,
                            )
                          }
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800 disabled:opacity-50"
                        >
                          {PDF_EXPORT_STATUSES.map((statusOption) => (
                            <option key={statusOption} value={statusOption}>
                              {statusOption}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDeleteJob(job)}
                          className="rounded border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-100 disabled:opacity-50"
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

export default PdfExportPanel;
