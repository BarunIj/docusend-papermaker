"use client";

import React, { useCallback, useEffect, useState } from "react";

type OverlayStatus = "ACTIVE" | "STALE" | "DISABLED" | "DEGRADED";

interface AppliedTerm {
  sourceTerm: string;
  lockedTranslation: string;
  occurrences: number;
}

interface OverlayItem {
  id: string;
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  targetLocale: string;
  unofficialBanner: boolean;
  status: OverlayStatus;
  version: number;
  auditChecksum: string;
  payloadJson: {
    render?: {
      renderedOverlayText?: string;
      unofficialBannerText?: string;
      appliedTerms?: AppliedTerm[];
      untranslatedTermsCount?: number;
      nonDestructive?: boolean;
    };
    notes?: string;
  };
  createdAt: string;
  updatedAt: string;
}

interface ListApiResponse {
  items?: OverlayItem[];
  degraded?: boolean;
  reason?: string;
  unofficialBannerText?: string;
  error?: { code?: string; message?: string };
}

const API_BASE = "/api/v2/docusend_papermaker/vdr-translation-overlay";
const BANNER_FALLBACK =
  "UNOFFICIAL TRANSLATION — FOR CONVENIENCE ONLY. ORIGINAL EXECUTED DOCUMENT GOVERNS.";

function parseGlossaryInput(raw: string): Array<{
  sourceTerm: string;
  lockedTranslation: string;
  caseSensitive: boolean;
}> {
  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [sourceTerm, lockedTranslation] = line
        .split("=")
        .map((s) => s.trim());
      if (!sourceTerm || !lockedTranslation) {
        return null;
      }
      return { sourceTerm, lockedTranslation, caseSensitive: false };
    })
    .filter(
      (
        entry,
      ): entry is {
        sourceTerm: string;
        lockedTranslation: string;
        caseSensitive: boolean;
      } => entry !== null,
    );
}

export function VdrTranslationOverlayPanel({ teamId }: { teamId: string }) {
  const [items, setItems] = useState<OverlayItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [degraded, setDegraded] = useState<boolean>(false);
  const [degradedReason, setDegradedReason] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [bannerText, setBannerText] = useState<string>(BANNER_FALLBACK);

  const [documentId, setDocumentId] = useState<string>("");
  const [targetLocale, setTargetLocale] = useState<string>("fr-FR");
  const [sourceText, setSourceText] = useState<string>("");
  const [glossaryRaw, setGlossaryRaw] = useState<string>(
    "Material Adverse Effect = Effet Défavorable Significatif\nIndemnification = Indemnisation",
  );
  const [notes, setNotes] = useState<string>("");

  const fetchOverlays = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const res = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          credentials: "same-origin",
          headers: { accept: "application/json" },
        },
      );
      const data = (await res.json()) as ListApiResponse;
      if (!res.ok) {
        setErrorMessage(
          data.error?.message ??
            `Failed to load overlays (HTTP ${res.status}).`,
        );
        return;
      }
      setItems(Array.isArray(data.items) ? data.items : []);
      setDegraded(Boolean(data.degraded));
      setDegradedReason(data.reason ?? null);
      if (data.unofficialBannerText) {
        setBannerText(data.unofficialBannerText);
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Network error loading overlays.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void fetchOverlays();
  }, [fetchOverlays]);

  const handleCreate = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitting(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const lockedTerms = parseGlossaryInput(glossaryRaw);
      const idempotencyKey =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? `overlay-${crypto.randomUUID()}`
          : `overlay-${Date.now()}`;

      const res = await fetch(API_BASE, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          teamId,
          idempotencyKey,
          documentId: documentId.trim(),
          targetLocale: targetLocale.trim(),
          sourceText,
          glossaryLock: {
            lockedTerms,
            enforceExactMatch: true,
          },
          unofficialBanner: true,
          ...(notes.trim() ? { notes: notes.trim() } : {}),
        }),
      });

      const data = (await res.json()) as {
        error?: { message?: string };
        idempotentReplay?: boolean;
      };

      if (!res.ok) {
        setErrorMessage(
          data.error?.message ??
            `Failed to create overlay (HTTP ${res.status}).`,
        );
        return;
      }

      setSuccessMessage(
        data.idempotentReplay
          ? "Existing translation overlay returned (idempotent replay)."
          : "Translation overlay created with locked M&A glossary terms.",
      );
      setDocumentId("");
      setSourceText("");
      setNotes("");
      await fetchOverlays();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Network error creating overlay.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleStatusUpdate = async (
    item: OverlayItem,
    nextStatus: OverlayStatus,
  ) => {
    setSubmitting(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const res = await fetch(API_BASE, {
        method: "PATCH",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          teamId,
          id: item.id,
          expectedVersion: item.version,
          status: nextStatus,
          unofficialBanner: true,
        }),
      });
      const data = (await res.json()) as { error?: { message?: string } };
      if (!res.ok) {
        setErrorMessage(
          data.error?.message ??
            `Failed to update status (HTTP ${res.status}).`,
        );
        return;
      }
      setSuccessMessage(`Overlay updated to ${nextStatus}.`);
      await fetchOverlays();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Network error updating overlay.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (id: string) => {
    setSubmitting(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const res = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(id)}`,
        {
          method: "DELETE",
          credentials: "same-origin",
          headers: { accept: "application/json" },
        },
      );
      const data = (await res.json()) as { error?: { message?: string } };
      if (!res.ok) {
        setErrorMessage(
          data.error?.message ??
            `Failed to delete overlay (HTTP ${res.status}).`,
        );
        return;
      }
      setSuccessMessage("Translation overlay deleted.");
      await fetchOverlays();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Network error deleting overlay.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section
      aria-label="Multi-Language Instant VDR Overlay & Glossary Lock"
      className="space-y-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm"
    >
      <header className="flex flex-col gap-1 border-b border-slate-200 pb-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-slate-900">
            VDR Translation Overlay &amp; Glossary Lock (R35-F64)
          </h2>
          <button
            type="button"
            onClick={() => void fetchOverlays()}
            disabled={loading || submitting}
            className="rounded border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            Refresh
          </button>
        </div>
        <div
          role="note"
          className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900"
        >
          {bannerText}
        </div>
      </header>

      {degraded && (
        <div
          role="status"
          className="rounded border border-orange-300 bg-orange-50 px-3 py-2 text-sm text-orange-900"
        >
          Service is operating in degraded mode
          {degradedReason ? ` (${degradedReason})` : ""}. Cached or empty state
          shown while the overlay backend recovers.
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800"
        >
          {errorMessage}
        </div>
      )}

      {successMessage && (
        <div
          role="status"
          className="rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-800"
        >
          {successMessage}
        </div>
      )}

      <form
        onSubmit={(e) => void handleCreate(e)}
        className="grid gap-3 rounded-md border border-slate-200 bg-slate-50 p-3 md:grid-cols-2"
      >
        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700">
          Document ID
          <input
            type="text"
            required
            value={documentId}
            onChange={(e) => setDocumentId(e.target.value)}
            placeholder="doc_spa_2026_01"
            className="rounded border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900"
          />
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700">
          Target Locale (BCP 47)
          <input
            type="text"
            required
            value={targetLocale}
            onChange={(e) => setTargetLocale(e.target.value)}
            placeholder="fr-FR"
            className="rounded border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900"
          />
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700 md:col-span-2">
          Source Excerpt (Non-Destructive)
          <textarea
            required
            rows={3}
            value={sourceText}
            onChange={(e) => setSourceText(e.target.value)}
            placeholder="Paste clause text to render a glossary-locked overlay..."
            className="rounded border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900"
          />
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700 md:col-span-2">
          Locked M&amp;A Glossary Terms (one per line: Source = Locked
          Translation)
          <textarea
            rows={3}
            value={glossaryRaw}
            onChange={(e) => setGlossaryRaw(e.target.value)}
            className="rounded border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs text-slate-900"
          />
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700 md:col-span-2">
          Reviewer Notes (optional)
          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Counsel-approved deal glossary v1"
            className="rounded border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900"
          />
        </label>

        <div className="flex items-center justify-end md:col-span-2">
          <button
            type="submit"
            disabled={submitting}
            className="rounded bg-slate-900 px-4 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? "Saving..." : "Create Overlay"}
          </button>
        </div>
      </form>

      {loading ? (
        <div className="py-6 text-center text-sm text-slate-500">
          Loading translation overlays...
        </div>
      ) : items.length === 0 ? (
        <div className="rounded border border-dashed border-slate-300 py-8 text-center text-sm text-slate-500">
          No translation overlays created for this team yet.
        </div>
      ) : (
        <ul className="space-y-3">
          {items.map((item) => (
            <li
              key={item.id}
              className="rounded-md border border-slate-200 p-3 text-sm"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-slate-900">
                    {item.documentId}
                  </span>
                  <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                    {item.targetLocale}
                  </span>
                  <span className="rounded bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-700">
                    {item.status} (v{item.version})
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <select
                    aria-label={`Status for ${item.documentId}`}
                    value={item.status}
                    disabled={submitting}
                    onChange={(e) =>
                      void handleStatusUpdate(
                        item,
                        e.target.value as OverlayStatus,
                      )
                    }
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800"
                  >
                    <option value="ACTIVE">ACTIVE</option>
                    <option value="STALE">STALE</option>
                    <option value="DISABLED">DISABLED</option>
                    <option value="DEGRADED">DEGRADED</option>
                  </select>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleDelete(item.id)}
                    className="rounded border border-red-200 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                  >
                    Delete
                  </button>
                </div>
              </div>

              {item.payloadJson?.render?.renderedOverlayText && (
                <p className="mt-2 rounded bg-slate-50 p-2 font-mono text-xs text-slate-800">
                  {item.payloadJson.render.renderedOverlayText}
                </p>
              )}

              <div className="mt-2 flex flex-wrap gap-3 text-xs text-slate-500">
                <span>
                  Applied glossary terms:{" "}
                  {item.payloadJson?.render?.appliedTerms?.length ?? 0}
                </span>
                <span>
                  Banner enforced: {item.unofficialBanner ? "Yes" : "No"}
                </span>
                <span className="truncate font-mono">
                  Checksum: {item.auditChecksum.slice(0, 16)}…
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
