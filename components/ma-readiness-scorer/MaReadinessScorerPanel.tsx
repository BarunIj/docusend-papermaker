"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";

type MaReadinessStatus =
  "READY" | "NEEDS_REMEDIATION" | "INCOMPLETE" | "DEGRADED";

interface MaReadinessScoreItem {
  id: string;
  teamId: string;
  idempotencyKey: string;
  sectorTaxonomy: string;
  coveragePct: number;
  missingDocsJson: string[];
  status: MaReadinessStatus;
  version: number;
  auditChecksum: string;
  createdAt: string;
  updatedAt: string;
}

const API_BASE = "/api/v2/docusend_papermaker/ma-readiness-scorer";

const SECTOR_OPTIONS = [
  "SAAS",
  "FINTECH",
  "HEALTHCARE",
  "MANUFACTURING",
  "GENERAL_CORPORATE",
] as const;

const STATUS_BADGE_CLASSES: Record<MaReadinessStatus, string> = {
  READY: "bg-emerald-100 text-emerald-800 border-emerald-200",
  NEEDS_REMEDIATION: "bg-amber-100 text-amber-800 border-amber-200",
  INCOMPLETE: "bg-slate-100 text-slate-700 border-slate-200",
  DEGRADED: "bg-rose-100 text-rose-800 border-rose-200",
};

export function MaReadinessScorerPanel({ teamId }: { teamId: string }) {
  const [items, setItems] = useState<MaReadinessScoreItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [degradedMessage, setDegradedMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const [sectorTaxonomy, setSectorTaxonomy] = useState<string>("SAAS");
  const [presentDocsInput, setPresentDocsInput] = useState<string>(
    "certificate_of_incorporation, bylaws, cap_table, audited_financials_3y",
  );
  const [idempotencyKey, setIdempotencyKey] = useState<string>("");

  const loadScores = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    setDegradedMessage(null);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          credentials: "include",
          cache: "no-store",
        },
      );
      const payload = (await response.json()) as {
        data?: MaReadinessScoreItem[];
        error?: { code?: string; message?: string };
      };
      if (response.status === 503) {
        setDegradedMessage(
          payload.error?.message ??
            "Readiness scoring service is temporarily degraded.",
        );
        return;
      }
      if (!response.ok) {
        setErrorMessage(
          payload.error?.message ??
            `Failed to load scores (${response.status}).`,
        );
        return;
      }
      const rows = Array.isArray(payload.data) ? payload.data : [];
      setItems(rows);
      if (rows.some((row) => row.status === "DEGRADED")) {
        setDegradedMessage(
          "One or more readiness assessments are marked DEGRADED.",
        );
      }
    } catch {
      setErrorMessage("Network error while loading M&A readiness scores.");
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadScores();
  }, [loadScores]);

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setErrorMessage(null);
    setDegradedMessage(null);
    setSuccessMessage(null);

    const presentDocs = presentDocsInput
      .split(",")
      .map((doc) => doc.trim())
      .filter((doc) => doc.length > 0);
    const key =
      idempotencyKey.trim() ||
      `f42-${sectorTaxonomy.toLowerCase()}-${Date.now()}`;

    try {
      const response = await fetch(API_BASE, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          teamId,
          idempotencyKey: key,
          sectorTaxonomy,
          presentDocs,
        }),
      });
      const payload = (await response.json()) as {
        data?: MaReadinessScoreItem;
        deduplicated?: boolean;
        error?: { message?: string };
      };
      if (response.status === 503) {
        setDegradedMessage(
          payload.error?.message ??
            "Service temporarily degraded; please retry later.",
        );
        return;
      }
      if (!response.ok || !payload.data) {
        setErrorMessage(
          payload.error?.message ??
            `Failed to create score (${response.status}).`,
        );
        return;
      }
      setSuccessMessage(
        payload.deduplicated
          ? `Returned existing assessment (${payload.data.coveragePct}% coverage).`
          : `Assessment created (${payload.data.coveragePct}% coverage — ${payload.data.status}).`,
      );
      setIdempotencyKey("");
      await loadScores();
    } catch {
      setErrorMessage("Network error while creating assessment.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleUpdateStatus(
    item: MaReadinessScoreItem,
    nextStatus: MaReadinessStatus,
  ) {
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(API_BASE, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: item.id,
          teamId,
          expectedVersion: item.version,
          status: nextStatus,
        }),
      });
      const payload = (await response.json()) as {
        data?: MaReadinessScoreItem;
        error?: { message?: string };
      };
      if (response.status === 503) {
        setDegradedMessage(
          payload.error?.message ?? "Service temporarily degraded.",
        );
        return;
      }
      if (!response.ok) {
        setErrorMessage(
          payload.error?.message ??
            `Failed to update status (${response.status}).`,
        );
        return;
      }
      setSuccessMessage(
        `Updated assessment status to ${nextStatus} (v${payload.data?.version ?? item.version + 1}).`,
      );
      await loadScores();
    } catch {
      setErrorMessage("Network error while updating assessment status.");
    }
  }

  async function handleDelete(item: MaReadinessScoreItem) {
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(
        `${API_BASE}?id=${encodeURIComponent(item.id)}&teamId=${encodeURIComponent(teamId)}`,
        {
          method: "DELETE",
          credentials: "include",
        },
      );
      const payload = (await response.json()) as {
        deleted?: boolean;
        error?: { message?: string };
      };
      if (!response.ok) {
        setErrorMessage(
          payload.error?.message ??
            `Failed to delete assessment (${response.status}).`,
        );
        return;
      }
      setSuccessMessage(`Deleted assessment ${item.id}.`);
      await loadScores();
    } catch {
      setErrorMessage("Network error while deleting assessment.");
    }
  }

  return (
    <section
      className="space-y-4 rounded-lg border border-slate-200 bg-white p-5 shadow-sm"
      aria-label="Automated M&A Index and Readiness Gap Scorer"
    >
      <header className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            M&amp;A Readiness Gap Scorer
          </h2>
          <p className="text-xs text-slate-500">
            Feature R35-F42 · Automated sector taxonomy coverage (&ge;85% READY)
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadScores()}
          className="rounded border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          disabled={loading}
        >
          Refresh
        </button>
      </header>

      {degradedMessage && (
        <div
          role="status"
          className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
        >
          <strong>Degraded:</strong> {degradedMessage}
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800"
        >
          {errorMessage}
        </div>
      )}

      {successMessage && (
        <div
          role="status"
          className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800"
        >
          {successMessage}
        </div>
      )}

      <form
        onSubmit={handleCreate}
        className="grid gap-3 rounded-md bg-slate-50 p-4"
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-xs font-medium text-slate-700">
            Sector Taxonomy
            <select
              value={sectorTaxonomy}
              onChange={(event) => setSectorTaxonomy(event.target.value)}
              className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
            >
              {SECTOR_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-xs font-medium text-slate-700">
            Idempotency Key (optional)
            <input
              type="text"
              value={idempotencyKey}
              onChange={(event) => setIdempotencyKey(event.target.value)}
              placeholder="Auto-generated if blank"
              className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
            />
          </label>
        </div>

        <label className="block text-xs font-medium text-slate-700">
          Present Documents (comma-separated)
          <textarea
            value={presentDocsInput}
            onChange={(event) => setPresentDocsInput(event.target.value)}
            rows={2}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
          />
        </label>

        <div>
          <button
            type="submit"
            disabled={submitting}
            className="rounded bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? "Scoring..." : "Run Readiness Score"}
          </button>
        </div>
      </form>

      {loading ? (
        <div className="py-6 text-center text-sm text-slate-500">
          Loading readiness assessments...
        </div>
      ) : items.length === 0 ? (
        <div className="rounded border border-dashed border-slate-300 py-6 text-center text-sm text-slate-500">
          No readiness assessments recorded yet for this team.
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item) => (
            <article
              key={item.id}
              className="rounded-md border border-slate-200 p-3.5 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-slate-900">
                    {item.sectorTaxonomy}
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${STATUS_BADGE_CLASSES[item.status]}`}
                  >
                    {item.status}
                  </span>
                  <span className="text-slate-600">
                    {item.coveragePct.toFixed(1)}% coverage
                  </span>
                  <span className="text-slate-400">v{item.version}</span>
                </div>
                <div className="flex items-center gap-2">
                  <select
                    aria-label={`Update status for ${item.id}`}
                    value={item.status}
                    onChange={(event) =>
                      void handleUpdateStatus(
                        item,
                        event.target.value as MaReadinessStatus,
                      )
                    }
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] text-slate-700"
                  >
                    <option value="READY">READY</option>
                    <option value="NEEDS_REMEDIATION">NEEDS_REMEDIATION</option>
                    <option value="INCOMPLETE">INCOMPLETE</option>
                    <option value="DEGRADED">DEGRADED</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => void handleDelete(item)}
                    className="rounded border border-red-200 px-2 py-1 text-[11px] font-medium text-red-700 hover:bg-red-50"
                  >
                    Delete
                  </button>
                </div>
              </div>
              {item.missingDocsJson.length > 0 && (
                <p className="mt-2 text-slate-600">
                  <strong className="text-slate-700">Missing docs:</strong>{" "}
                  {item.missingDocsJson.join(", ")}
                </p>
              )}
              <p className="mt-1 truncate font-mono text-[10px] text-slate-400">
                key={item.idempotencyKey} · checksum={item.auditChecksum}
              </p>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
