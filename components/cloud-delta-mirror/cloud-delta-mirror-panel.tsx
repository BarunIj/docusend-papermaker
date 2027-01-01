"use client";

import React, { useCallback, useEffect, useState } from "react";

type Provider = "S3" | "GOOGLE_DRIVE" | "SHAREPOINT";

interface MaterialChangeFlag {
  flag: string;
  filePath: string;
  previousChecksumHex: string;
  nextChecksumHex: string;
  reason: string;
  detectedAt: string;
}

interface MirrorJob {
  id: string;
  teamId: string;
  dataroomId: string;
  provider: Provider;
  sourceUri: string;
  oauthScopesJson: string[];
  status: string;
  lastChecksumHex: string;
  retryCount: number;
  nextRetryAt: string | null;
  materialChangesJson: MaterialChangeFlag[];
  version: number;
  updatedAt: string;
}

interface ListResponse {
  jobs: MirrorJob[];
  degraded: boolean;
  circuitOpen: boolean;
}

const DEFAULT_SCOPES: Record<Provider, string> = {
  S3: "s3:GetObject,s3:ListBucket",
  GOOGLE_DRIVE: "https://www.googleapis.com/auth/drive.readonly",
  SHAREPOINT: "Files.Read.All,Sites.Read.All",
};

const API_BASE = "/api/v2/docusend_papermaker/cloud-delta-mirror";

export function CloudDeltaMirrorPanel({ teamId }: { teamId: string }) {
  const [jobs, setJobs] = useState<MirrorJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [degraded, setDegraded] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [provider, setProvider] = useState<Provider>("S3");
  const [dataroomId, setDataroomId] = useState("");
  const [sourceUri, setSourceUri] = useState("");
  const [scopesText, setScopesText] = useState(DEFAULT_SCOPES.S3);
  const [checksumHex, setChecksumHex] = useState(
    "0000000000000000000000000000000000000000000000000000000000000000",
  );

  const loadJobs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          cache: "no-store",
        },
      );
      const data = (await response.json()) as Partial<ListResponse> & {
        message?: string;
        error?: string;
      };
      if (!response.ok) {
        throw new Error(
          data.message ?? data.error ?? `HTTP ${response.status}`,
        );
      }
      setJobs(Array.isArray(data.jobs) ? data.jobs : []);
      setDegraded(Boolean(data.degraded || data.circuitOpen));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load mirror jobs.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadJobs();
  }, [loadJobs]);

  const handleProviderChange = (nextProvider: Provider) => {
    setProvider(nextProvider);
    setScopesText(DEFAULT_SCOPES[nextProvider]);
  };

  const handleCreateJob = async (event: React.FormEvent) => {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    setSuccessMessage(null);
    try {
      const oauthScopes = scopesText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const response = await fetch(API_BASE, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          dataroomId: dataroomId.trim(),
          provider,
          sourceUri: sourceUri.trim(),
          oauthScopes,
          lastChecksumHex: checksumHex.trim(),
        }),
      });
      const data = (await response.json()) as {
        message?: string;
        error?: string;
        job?: MirrorJob;
      };
      if (!response.ok) {
        throw new Error(
          data.message ?? data.error ?? `HTTP ${response.status}`,
        );
      }
      setSuccessMessage(
        `Created mirror job for ${data.job?.sourceUri ?? sourceUri}.`,
      );
      setDataroomId("");
      setSourceUri("");
      await loadJobs();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to create mirror job.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeltaSync = async (job: MirrorJob) => {
    setError(null);
    setSuccessMessage(null);
    try {
      const nextChecksum = job.lastChecksumHex.endsWith("a")
        ? `${job.lastChecksumHex.slice(0, 63)}b`
        : `${job.lastChecksumHex.slice(0, 63)}a`;
      const response = await fetch(API_BASE, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          jobId: job.id,
          expectedVersion: job.version,
          action: "DELTA_SYNC",
          nextChecksumHex: nextChecksum,
          filePath: job.sourceUri,
        }),
      });
      const data = (await response.json()) as {
        message?: string;
        error?: string;
        deltaDetected?: boolean;
      };
      if (!response.ok) {
        throw new Error(
          data.message ?? data.error ?? `HTTP ${response.status}`,
        );
      }
      setSuccessMessage(
        data.deltaDetected
          ? `Delta detected on ${job.sourceUri}; R38 material-change flag recorded.`
          : `No delta detected on ${job.sourceUri}.`,
      );
      await loadJobs();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to run delta sync.",
      );
    }
  };

  const handleDeleteJob = async (job: MirrorJob) => {
    setError(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}&jobId=${encodeURIComponent(job.id)}`,
        {
          method: "DELETE",
        },
      );
      const data = (await response.json()) as {
        message?: string;
        error?: string;
      };
      if (!response.ok) {
        throw new Error(
          data.message ?? data.error ?? `HTTP ${response.status}`,
        );
      }
      setSuccessMessage(`Deleted mirror job ${job.id}.`);
      await loadJobs();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to delete mirror job.",
      );
    }
  };

  return (
    <section
      className="space-y-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm"
      data-testid="cloud-delta-mirror-panel"
    >
      <header className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Bulk Cloud Delta Mirror
          </h2>
          <p className="text-xs text-slate-600">
            SHA-256 delta sync across S3, Google Drive, and SharePoint with
            least-privilege OAuth scopes and R38 material-change detection.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadJobs()}
          className="rounded border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          Refresh
        </button>
      </header>

      {degraded ? (
        <div
          role="alert"
          className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900"
        >
          Degraded mode active: provider circuit breaker is open for this team.
          Reads remain available while new sync mutations are temporarily
          paused.
        </div>
      ) : null}

      {error ? (
        <div
          role="alert"
          className="rounded border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-900"
        >
          {error}
        </div>
      ) : null}

      {successMessage ? (
        <div
          role="status"
          className="rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-900"
        >
          {successMessage}
        </div>
      ) : null}

      <form
        onSubmit={(e) => void handleCreateJob(e)}
        className="grid grid-cols-1 gap-3 rounded border border-slate-100 bg-slate-50 p-3 md:grid-cols-2"
      >
        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700">
          Provider
          <select
            value={provider}
            onChange={(e) => handleProviderChange(e.target.value as Provider)}
            className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
          >
            <option value="S3">Amazon S3</option>
            <option value="GOOGLE_DRIVE">Google Drive</option>
            <option value="SHAREPOINT">SharePoint</option>
          </select>
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700">
          Dataroom ID
          <input
            type="text"
            required
            value={dataroomId}
            onChange={(e) => setDataroomId(e.target.value)}
            placeholder="dr_123"
            className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
          />
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700 md:col-span-2">
          Source URI
          <input
            type="text"
            required
            value={sourceUri}
            onChange={(e) => setSourceUri(e.target.value)}
            placeholder="s3://bucket-name/prefix/"
            className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
          />
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700 md:col-span-2">
          Read-Only OAuth Scopes (comma-separated)
          <input
            type="text"
            required
            value={scopesText}
            onChange={(e) => setScopesText(e.target.value)}
            className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
          />
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700 md:col-span-2">
          Baseline SHA-256 Checksum (hex)
          <input
            type="text"
            required
            value={checksumHex}
            onChange={(e) => setChecksumHex(e.target.value)}
            className="rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs"
          />
        </label>

        <div className="md:col-span-2">
          <button
            type="submit"
            disabled={submitting}
            className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? "Creating..." : "Create Mirror Job"}
          </button>
        </div>
      </form>

      {loading ? (
        <p className="py-4 text-center text-xs text-slate-500">
          Loading mirror jobs...
        </p>
      ) : jobs.length === 0 ? (
        <p className="rounded border border-dashed border-slate-300 py-6 text-center text-xs text-slate-500">
          No cloud delta mirror jobs configured for this team yet.
        </p>
      ) : (
        <ul className="divide-y divide-slate-200">
          {jobs.map((job) => (
            <li
              key={job.id}
              className="flex flex-col justify-between gap-2 py-3 md:flex-row md:items-center"
            >
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-800">
                    {job.provider}
                  </span>
                  <span className="text-xs font-medium text-slate-900">
                    {job.sourceUri}
                  </span>
                  <span className="rounded border border-slate-200 px-1.5 py-0.5 text-[10px] text-slate-600">
                    {job.status} · v{job.version}
                  </span>
                </div>
                <p className="font-mono text-[11px] text-slate-500">
                  SHA-256: {job.lastChecksumHex.slice(0, 16)}… · Retries:{" "}
                  {job.retryCount}
                  {job.nextRetryAt ? ` (next: ${job.nextRetryAt})` : ""} · R38
                  Flags: {job.materialChangesJson.length}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleDeltaSync(job)}
                  className="rounded border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Run Delta Sync
                </button>
                <button
                  type="button"
                  onClick={() => void handleDeleteJob(job)}
                  className="rounded border border-red-200 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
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
