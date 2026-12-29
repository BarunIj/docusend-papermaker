"use client";

import React, { useCallback, useEffect, useId, useState } from "react";
import {
  type DegradedFallbackMetadata,
  type DynamicWatermarkPolicyRecord,
  type RenderedForensicWatermark,
} from "@/lib/dynamic-watermarks/types";

export interface DynamicWatermarkPanelProps {
  teamId: string;
  defaultDocumentId?: string;
  apiBasePath?: string;
}

interface PolicyFormState {
  documentId: string;
  templateText: string;
  opacity: number;
  rotationDeg: number;
  screenshotFenceEnabled: boolean;
  blurOnFocusLoss: boolean;
}

const DEFAULT_API_PATH =
  "/api/v2/docusend_papermaker/dynamic-watermarks-screenshot-fence";

export function DynamicWatermarkPanel({
  teamId,
  defaultDocumentId = "",
  apiBasePath = DEFAULT_API_PATH,
}: DynamicWatermarkPanelProps) {
  const formIdPrefix = useId();
  const [policies, setPolicies] = useState<DynamicWatermarkPolicyRecord[]>([]);
  const [selectedPolicyId, setSelectedPolicyId] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [degradedModeActive, setDegradedModeActive] = useState<boolean>(false);
  const [degradedMetadata, setDegradedMetadata] =
    useState<DegradedFallbackMetadata | null>(null);
  const [previewWatermark, setPreviewWatermark] =
    useState<RenderedForensicWatermark | null>(null);
  const [viewerIdentity, setViewerIdentity] = useState<string>(
    "reviewer@example.com",
  );
  const [focusBlurred, setFocusBlurred] = useState<boolean>(false);
  const [formState, setFormState] = useState<PolicyFormState>({
    documentId: defaultDocumentId,
    templateText: "CONFIDENTIAL | {{viewer_hash}} | {{timestamp}}",
    opacity: 0.25,
    rotationDeg: -35,
    screenshotFenceEnabled: true,
    blurOnFocusLoss: true,
  });

  const loadPolicies = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const response = await fetch(
        `${apiBasePath}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          cache: "no-store",
        },
      );
      const data = (await response.json()) as {
        policies?: DynamicWatermarkPolicyRecord[];
        degradedModeActive?: boolean;
        error?: string;
      };
      if (!response.ok) {
        throw new Error(
          data.error ?? `Failed to load policies (${response.status})`,
        );
      }
      const nextPolicies = data.policies ?? [];
      setPolicies(nextPolicies);
      setDegradedModeActive(Boolean(data.degradedModeActive));
      if (nextPolicies.length > 0 && !selectedPolicyId) {
        setSelectedPolicyId(nextPolicies[0].id);
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Unable to load watermark policies",
      );
    } finally {
      setLoading(false);
    }
  }, [apiBasePath, selectedPolicyId, teamId]);

  useEffect(() => {
    void loadPolicies();
  }, [loadPolicies]);

  useEffect(() => {
    const handleBlur = () => {
      if (formState.blurOnFocusLoss && formState.screenshotFenceEnabled) {
        setFocusBlurred(true);
      }
    };
    const handleFocus = () => setFocusBlurred(false);
    window.addEventListener("blur", handleBlur);
    window.addEventListener("focus", handleFocus);
    return () => {
      window.removeEventListener("blur", handleBlur);
      window.removeEventListener("focus", handleFocus);
    };
  }, [formState.blurOnFocusLoss, formState.screenshotFenceEnabled]);

  const handleCreatePolicy = async (
    event: React.FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();
    setSubmitting(true);
    setErrorMessage(null);
    try {
      const idempotencyKey = `ui-${teamId}-${formState.documentId}-${Date.now()}`;
      const response = await fetch(apiBasePath, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({
          teamId,
          documentId: formState.documentId,
          templateText: formState.templateText,
          opacity: formState.opacity,
          rotationDeg: formState.rotationDeg,
          screenshotFenceEnabled: formState.screenshotFenceEnabled,
          blurOnFocusLoss: formState.blurOnFocusLoss,
        }),
      });
      const data = (await response.json()) as {
        policy?: DynamicWatermarkPolicyRecord;
        error?: string;
      };
      if (!response.ok || !data.policy) {
        throw new Error(
          data.error ?? `Failed to create policy (${response.status})`,
        );
      }
      setPolicies((prev) => [
        data.policy as DynamicWatermarkPolicyRecord,
        ...prev,
      ]);
      setSelectedPolicyId(data.policy.id);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to save watermark policy",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleRenderPreview = async (policyId: string) => {
    setSubmitting(true);
    setErrorMessage(null);
    try {
      const response = await fetch(apiBasePath, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          teamId,
          action: "render",
          policyId,
          viewerIdentity,
          signals: {
            focusLostCount: focusBlurred ? 1 : 0,
          },
        }),
      });
      const data = (await response.json()) as {
        watermark?: RenderedForensicWatermark;
        error?: string;
      };
      if (!response.ok || !data.watermark) {
        throw new Error(
          data.error ??
            `Failed to render forensic preview (${response.status})`,
        );
      }
      setPreviewWatermark(data.watermark);
      if (
        data.watermark.degradedFallbackUsed &&
        data.watermark.degradedMetadata
      ) {
        setDegradedModeActive(true);
        setDegradedMetadata(data.watermark.degradedMetadata);
      } else {
        setDegradedMetadata(null);
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Failed to render forensic preview",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeletePolicy = async (policyId: string) => {
    setSubmitting(true);
    setErrorMessage(null);
    try {
      const response = await fetch(
        `${apiBasePath}?teamId=${encodeURIComponent(teamId)}&policyId=${encodeURIComponent(policyId)}`,
        {
          method: "DELETE",
        },
      );
      const data = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(
          data.error ?? `Failed to delete policy (${response.status})`,
        );
      }
      setPolicies((prev) => prev.filter((item) => item.id !== policyId));
      if (selectedPolicyId === policyId) {
        setSelectedPolicyId("");
        setPreviewWatermark(null);
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Failed to delete watermark policy",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const previewText =
    previewWatermark?.renderedText ??
    formState.templateText
      .replace(/\{\{\s*viewer_hash\s*\}\}/gi, "a1b2c3d4e5f6")
      .replace(
        /\{\{\s*document_id\s*\}\}/gi,
        formState.documentId || "doc_preview",
      )
      .replace(
        /\{\{\s*timestamp\s*\}\}/gi,
        new Date().toISOString().slice(0, 19),
      );

  const previewOpacity = previewWatermark?.opacity ?? formState.opacity;
  const previewRotation =
    previewWatermark?.rotationDeg ?? formState.rotationDeg;

  return (
    <section
      aria-labelledby={`${formIdPrefix}-heading`}
      aria-busy={loading || submitting}
      className="space-y-6 rounded-xl border border-slate-200 bg-white p-6 shadow-sm"
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2
            id={`${formIdPrefix}-heading`}
            className="text-lg font-semibold text-slate-900"
          >
            Dynamic Watermarks &amp; Screenshot Fence
          </h2>
          <p className="text-sm text-slate-600">
            Configure AES-256-GCM forensic overlays and focus-loss screenshot
            fencing per document.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadPolicies()}
          disabled={loading || submitting}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Refresh
        </button>
      </header>

      {(degradedModeActive || degradedMetadata) && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
        >
          <p className="font-medium">
            Degraded Fallback Active (
            {degradedMetadata?.code ?? "OWN03_PROVIDER_UNAVAILABLE"})
          </p>
          <p className="mt-1 text-xs">
            Screenshot-fence risk scorer is temporarily unavailable for this
            tenant. Deterministic static forensic overlay is active.
            {degradedMetadata?.correlation_id
              ? ` Correlation ID: ${degradedMetadata.correlation_id}`
              : ""}
          </p>
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800"
        >
          {errorMessage}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <form onSubmit={handleCreatePolicy} className="space-y-4">
          <div>
            <label
              htmlFor={`${formIdPrefix}-document`}
              className="block text-sm font-medium text-slate-700"
            >
              Document ID
            </label>
            <input
              id={`${formIdPrefix}-document`}
              type="text"
              required
              value={formState.documentId}
              onChange={(e) =>
                setFormState((prev) => ({
                  ...prev,
                  documentId: e.target.value,
                }))
              }
              placeholder="doc_01J..."
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>

          <div>
            <label
              htmlFor={`${formIdPrefix}-template`}
              className="block text-sm font-medium text-slate-700"
            >
              Watermark Template
            </label>
            <input
              id={`${formIdPrefix}-template`}
              type="text"
              required
              value={formState.templateText}
              onChange={(e) =>
                setFormState((prev) => ({
                  ...prev,
                  templateText: e.target.value,
                }))
              }
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label
                htmlFor={`${formIdPrefix}-opacity`}
                className="block text-sm font-medium text-slate-700"
              >
                Opacity ({Math.round(formState.opacity * 100)}%)
              </label>
              <input
                id={`${formIdPrefix}-opacity`}
                type="range"
                min={0.05}
                max={1}
                step={0.05}
                value={formState.opacity}
                onChange={(e) =>
                  setFormState((prev) => ({
                    ...prev,
                    opacity: Number(e.target.value),
                  }))
                }
                className="mt-2 w-full"
              />
            </div>

            <div>
              <label
                htmlFor={`${formIdPrefix}-rotation`}
                className="block text-sm font-medium text-slate-700"
              >
                Rotation ({formState.rotationDeg}deg)
              </label>
              <input
                id={`${formIdPrefix}-rotation`}
                type="range"
                min={-90}
                max={90}
                step={5}
                value={formState.rotationDeg}
                onChange={(e) =>
                  setFormState((prev) => ({
                    ...prev,
                    rotationDeg: Number(e.target.value),
                  }))
                }
                className="mt-2 w-full"
              />
            </div>
          </div>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-slate-700">
              Screenshot Fence Controls
            </legend>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={formState.screenshotFenceEnabled}
                onChange={(e) =>
                  setFormState((prev) => ({
                    ...prev,
                    screenshotFenceEnabled: e.target.checked,
                  }))
                }
              />
              Enable Screenshot Fence Risk Scoring
            </label>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={formState.blurOnFocusLoss}
                onChange={(e) =>
                  setFormState((prev) => ({
                    ...prev,
                    blurOnFocusLoss: e.target.checked,
                  }))
                }
              />
              Blur Document Surface on Window Focus Loss
            </label>
          </fieldset>

          <button
            type="submit"
            disabled={submitting}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? "Saving..." : "Create Watermark Policy"}
          </button>
        </form>

        <div className="space-y-4">
          <div className="flex items-end gap-2">
            <div className="flex-1">
              <label
                htmlFor={`${formIdPrefix}-viewer`}
                className="block text-sm font-medium text-slate-700"
              >
                Preview Viewer Identity (SHA-256 Hashed Server-Side)
              </label>
              <input
                id={`${formIdPrefix}-viewer`}
                type="text"
                value={viewerIdentity}
                onChange={(e) => setViewerIdentity(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900"
              />
            </div>
            <button
              type="button"
              disabled={!selectedPolicyId || submitting}
              onClick={() => void handleRenderPreview(selectedPolicyId)}
              className="rounded-md border border-slate-300 bg-slate-50 px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-50"
            >
              Render Forensic Preview
            </button>
          </div>

          <div
            aria-label="Forensic watermark preview surface"
            className={`relative flex h-56 items-center justify-center overflow-hidden rounded-lg border border-slate-200 bg-slate-50 p-4 select-none transition ${
              focusBlurred ? "blur-md" : ""
            }`}
          >
            <div className="space-y-2 text-center text-xs text-slate-500">
              <p className="font-medium text-slate-700">
                Protected Document Canvas
              </p>
              <p>Confidential financial &amp; deal-room preview content</p>
            </div>
            <div
              aria-hidden="true"
              style={{
                opacity: previewOpacity,
                transform: `rotate(${previewRotation}deg)`,
              }}
              className="pointer-events-none absolute inset-0 flex items-center justify-center text-center text-sm font-bold tracking-wider text-slate-900"
            >
              {previewText}
            </div>
          </div>

          {previewWatermark && (
            <dl className="grid grid-cols-2 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
              <div>
                <dt className="font-medium text-slate-500">Fence Risk Score</dt>
                <dd>{previewWatermark.fenceRiskScore.toFixed(4)}</dd>
              </div>
              <div>
                <dt className="font-medium text-slate-500">Fence Action</dt>
                <dd>{previewWatermark.fenceAction}</dd>
              </div>
              <div>
                <dt className="font-medium text-slate-500">
                  Server Eval Latency
                </dt>
                <dd>{previewWatermark.evaluationLatencyMs} ms</dd>
              </div>
              <div>
                <dt className="font-medium text-slate-500">Viewer Hash</dt>
                <dd className="truncate font-mono">
                  {previewWatermark.viewerHash}
                </dd>
              </div>
            </dl>
          )}
        </div>
      </div>

      <div className="border-t border-slate-200 pt-4">
        <h3 className="text-sm font-semibold text-slate-900">
          Active Policies
        </h3>
        {loading ? (
          <p role="status" className="mt-2 text-sm text-slate-500">
            Loading dynamic watermark policies...
          </p>
        ) : policies.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">
            No watermark policies configured for this team yet. Create one above
            to protect your documents.
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-slate-200 rounded-lg border border-slate-200">
            {policies.map((policy) => (
              <li
                key={policy.id}
                className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm"
              >
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-slate-900">
                    {policy.documentId}{" "}
                    <span className="ml-1 rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">
                      v{policy.version} · {policy.status}
                    </span>
                  </p>
                  <p className="truncate text-xs text-slate-600">
                    {policy.templateText} (opacity {policy.opacity}, rotation{" "}
                    {policy.rotationDeg}deg)
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedPolicyId(policy.id)}
                    className={`rounded-md border px-2.5 py-1 text-xs font-medium ${
                      selectedPolicyId === policy.id
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-300 text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    {selectedPolicyId === policy.id ? "Selected" : "Select"}
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleDeletePolicy(policy.id)}
                    className="rounded-md border border-red-200 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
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
