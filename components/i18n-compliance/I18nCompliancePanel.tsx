"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";

type TextDirection = "LTR" | "RTL";
type BundleStatus = "PUBLISHED" | "DRAFT" | "ARCHIVED" | "DEGRADED";

interface I18nOverrideBundleItem {
  id: string;
  teamId: string;
  idempotencyKey: string;
  locale: string;
  direction: TextDirection;
  regionCode: string;
  gzipSizeBytes: number;
  slaCompliant: boolean;
  slaMaxBytes: number;
  status: BundleStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

const API_BASE = "/api/v2/docusend_papermaker/i18n-compliance";

const STATUS_OPTIONS: BundleStatus[] = [
  "PUBLISHED",
  "DRAFT",
  "ARCHIVED",
  "DEGRADED",
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(2)} KB`;
}

export function I18nCompliancePanel({ teamId }: { teamId: string }) {
  const [bundles, setBundles] = useState<I18nOverrideBundleItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [degradedBanner, setDegradedBanner] = useState<string | null>(null);

  const [locale, setLocale] = useState<string>("ar-SA");
  const [regionCode, setRegionCode] = useState<string>("MENA");
  const [payloadText, setPayloadText] = useState<string>(
    '{\n  "sign_button": "توقيع",\n  "compliance_notice": "معتمد إقليمياً"\n}',
  );

  const loadBundles = useCallback(async () => {
    if (!teamId.trim()) {
      setError("A valid teamId is required.");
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
          credentials: "same-origin",
          headers: { accept: "application/json" },
          cache: "no-store",
        },
      );
      const data = await response.json();
      if (!response.ok) {
        throw new Error(
          data?.error ?? `Failed to load bundles (${response.status}).`,
        );
      }
      const nextBundles: I18nOverrideBundleItem[] = Array.isArray(data?.bundles)
        ? data.bundles
        : [];
      setBundles(nextBundles);
      if (data?.degraded) {
        setDegradedBanner(
          "One or more localization bundles exceed the 15 KB gzipped SLA or are marked DEGRADED.",
        );
      } else {
        setDegradedBanner(null);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to load i18n bundles.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadBundles();
  }, [loadBundles]);

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSuccess(null);

    let parsedPayload: Record<string, unknown>;
    try {
      const raw: unknown = JSON.parse(payloadText);
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new Error("Override payload must be a JSON object.");
      }
      parsedPayload = raw as Record<string, unknown>;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid JSON payload.");
      return;
    }

    setSubmitting(true);
    try {
      const idempotencyKey =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? `f33-${crypto.randomUUID()}`
          : `f33-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

      const response = await fetch(API_BASE, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "idempotency-key": idempotencyKey,
        },
        body: JSON.stringify({
          teamId,
          idempotencyKey,
          locale: locale.trim(),
          regionCode: regionCode.trim() || "GLOBAL",
          payloadJson: parsedPayload,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data?.error ?? `Create failed (${response.status}).`);
      }

      if (data?.degraded) {
        setDegradedBanner(
          data?.slaWarning ??
            "Created bundle is DEGRADED because it exceeded the <15 KB gzipped SLA.",
        );
      }
      setSuccess(
        `Saved ${data.bundle.locale} (${data.bundle.direction}) bundle v${data.bundle.version}.`,
      );
      await loadBundles();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create bundle.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleStatusUpdate = async (
    bundle: I18nOverrideBundleItem,
    nextStatus: BundleStatus,
  ) => {
    setError(null);
    setSuccess(null);
    setSubmitting(true);
    try {
      const response = await fetch(API_BASE, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          id: bundle.id,
          expectedVersion: bundle.version,
          status: nextStatus,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data?.error ?? `Update failed (${response.status}).`);
      }
      setSuccess(
        `Updated ${bundle.locale} to ${data.bundle.status} (v${data.bundle.version}).`,
      );
      await loadBundles();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update status.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (bundle: I18nOverrideBundleItem) => {
    setError(null);
    setSuccess(null);
    setSubmitting(true);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(bundle.id)}&expectedVersion=${bundle.version}`,
        {
          method: "DELETE",
          credentials: "same-origin",
        },
      );
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data?.error ?? `Delete failed (${response.status}).`);
      }
      setSuccess(`Deleted ${bundle.locale} bundle.`);
      await loadBundles();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete bundle.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            i18n, RTL &amp; Regional Compliance Bundles
          </h2>
          <p className="text-sm text-slate-600">
            Automatic RTL detection (ar, he, fa, ur) with &lt;15 KB gzipped
            bundle SLA enforcement.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadBundles()}
          disabled={loading || submitting}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Refresh
        </button>
      </header>

      {degradedBanner ? (
        <div
          role="alert"
          className="rounded-md border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-900"
        >
          <strong>Degraded SLA Notice:</strong> {degradedBanner}
        </div>
      ) : null}

      {error ? (
        <div
          role="alert"
          className="rounded-md border border-red-300 bg-red-50 px-4 py-2 text-sm text-red-900"
        >
          {error}
        </div>
      ) : null}

      {success ? (
        <div
          role="status"
          className="rounded-md border border-emerald-300 bg-emerald-50 px-4 py-2 text-sm text-emerald-900"
        >
          {success}
        </div>
      ) : null}

      <form
        onSubmit={(e) => void handleCreate(e)}
        className="space-y-3 rounded-md border border-slate-200 p-4"
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="font-medium text-slate-700">Locale (BCP 47)</span>
            <input
              type="text"
              value={locale}
              onChange={(e) => setLocale(e.target.value)}
              placeholder="ar-SA, he-IL, fa-IR, ur-PK, en-US"
              required
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
            />
          </label>
          <label className="block text-sm">
            <span className="font-medium text-slate-700">Region Code</span>
            <input
              type="text"
              value={regionCode}
              onChange={(e) => setRegionCode(e.target.value)}
              placeholder="GLOBAL, EU, MENA, APAC"
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
            />
          </label>
        </div>
        <label className="block text-sm">
          <span className="font-medium text-slate-700">
            Override Payload (JSON)
          </span>
          <textarea
            value={payloadText}
            onChange={(e) => setPayloadText(e.target.value)}
            rows={4}
            required
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-1.5 font-mono text-xs"
          />
        </label>
        <button
          type="submit"
          disabled={submitting}
          className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {submitting ? "Saving..." : "Create Override Bundle"}
        </button>
      </form>

      {loading ? (
        <p className="py-6 text-center text-sm text-slate-500">
          Loading i18n override bundles...
        </p>
      ) : bundles.length === 0 ? (
        <p className="rounded-md border border-dashed border-slate-300 py-8 text-center text-sm text-slate-500">
          No i18n compliance override bundles found for this team yet.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-600">
              <tr>
                <th className="px-3 py-2">Locale</th>
                <th className="px-3 py-2">Dir</th>
                <th className="px-3 py-2">Region</th>
                <th className="px-3 py-2">Gzip Size</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Version</th>
                <th className="px-3 py-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {bundles.map((bundle) => (
                <tr key={bundle.id}>
                  <td className="px-3 py-2 font-medium text-slate-900">
                    {bundle.locale}
                  </td>
                  <td className="px-3 py-2">{bundle.direction}</td>
                  <td className="px-3 py-2">{bundle.regionCode}</td>
                  <td className="px-3 py-2">
                    <span
                      className={
                        bundle.slaCompliant
                          ? "text-emerald-700"
                          : "font-semibold text-amber-700"
                      }
                    >
                      {formatBytes(bundle.gzipSizeBytes)}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    <select
                      aria-label={`Status for ${bundle.locale}`}
                      value={bundle.status}
                      disabled={submitting}
                      onChange={(e) =>
                        void handleStatusUpdate(
                          bundle,
                          e.target.value as BundleStatus,
                        )
                      }
                      className="rounded border border-slate-300 px-2 py-1 text-xs"
                    >
                      {STATUS_OPTIONS.map((statusOption) => (
                        <option key={statusOption} value={statusOption}>
                          {statusOption}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-3 py-2">v{bundle.version}</td>
                  <td className="px-3 py-2">
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleDelete(bundle)}
                      className="rounded border border-red-200 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
