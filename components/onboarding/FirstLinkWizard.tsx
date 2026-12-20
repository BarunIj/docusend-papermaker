"use client";

import React, { useState } from "react";

import { MAX_FIRST_LINK_FILE_SIZE_BYTES } from "@/lib/usage-metering/plan-limits";
import {
  BillingProvider,
  FirstLinkOnboardingResult,
} from "@/lib/usage-metering/types";

export interface FirstLinkWizardProps {
  teamId: string;
  onCreated?: (result: FirstLinkOnboardingResult) => void;
  onUpgradeClick?: (provider: BillingProvider) => void;
}

type WizardStatus = "idle" | "loading" | "error" | "paywall" | "success";

interface ApiErrorShape {
  error?: {
    code?: string;
    message?: string;
  };
}

const PAYMENT_PROVIDERS: ReadonlyArray<{
  id: BillingProvider;
  label: string;
  regionHint: string;
}> = [
  {
    id: "RAZORPAY",
    label: "Upgrade via Razorpay",
    regionHint: "UPI / Cards (IN)",
  },
  {
    id: "LEMON_SQUEEZY",
    label: "Upgrade via Lemon Squeezy",
    regionHint: "Global MoR",
  },
  { id: "PADDLE", label: "Upgrade via Paddle", regionHint: "Global B2B / VAT" },
];

export function FirstLinkWizard({
  teamId,
  onCreated,
  onUpgradeClick,
}: FirstLinkWizardProps): React.ReactElement {
  const [documentTitle, setDocumentTitle] = useState<string>("");
  const [fileName, setFileName] = useState<string>("");
  const [fileSizeBytes, setFileSizeBytes] = useState<number>(1024 * 256);
  const [status, setStatus] = useState<WizardStatus>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [result, setResult] = useState<FirstLinkOnboardingResult | null>(null);
  const [copied, setCopied] = useState<boolean>(false);

  const handleFileChange = (
    event: React.ChangeEvent<HTMLInputElement>,
  ): void => {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }
    setFileName(file.name);
    setFileSizeBytes(file.size);
    if (documentTitle.trim().length === 0) {
      const derivedTitle = file.name.replace(/\.[^.]+$/, "");
      setDocumentTitle(derivedTitle);
    }
  };

  const handleSubmit = async (
    event: React.FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    setErrorMessage(null);
    setCopied(false);

    const trimmedTitle = documentTitle.trim();
    if (!trimmedTitle) {
      setStatus("error");
      setErrorMessage(
        "Please enter a document title to create your trackable link.",
      );
      return;
    }

    if (fileSizeBytes <= 0 || fileSizeBytes > MAX_FIRST_LINK_FILE_SIZE_BYTES) {
      setStatus("error");
      setErrorMessage(
        "File size must be greater than 0 bytes and at most 50 MB.",
      );
      return;
    }

    setStatus("loading");
    try {
      const response = await fetch(
        `/api/v2/teams/${encodeURIComponent(teamId)}/onboarding/first-link`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            documentTitle: trimmedTitle,
            fileName: fileName.trim() || undefined,
            fileSizeBytes,
          }),
        },
      );

      if (response.status === 402) {
        const body = (await response.json().catch(() => ({}))) as ApiErrorShape;
        setStatus("paywall");
        setErrorMessage(
          body.error?.message ??
            "You have reached your current plan limit. Upgrade to continue creating links.",
        );
        return;
      }

      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as ApiErrorShape;
        setStatus("error");
        setErrorMessage(
          body.error?.message ?? "Unable to create your first link right now.",
        );
        return;
      }

      const data = (await response.json()) as FirstLinkOnboardingResult;
      setResult(data);
      setStatus("success");
      if (onCreated) {
        onCreated(data);
      }
    } catch {
      setStatus("error");
      setErrorMessage(
        "Network error while creating your link. Please try again.",
      );
    }
  };

  const handleCopyShareUrl = async (): Promise<void> => {
    if (!result) {
      return;
    }
    try {
      const fullUrl =
        typeof window !== "undefined"
          ? `${window.location.origin}${result.shareUrl}`
          : result.shareUrl;
      await navigator.clipboard.writeText(fullUrl);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const handleReset = (): void => {
    setDocumentTitle("");
    setFileName("");
    setFileSizeBytes(1024 * 256);
    setResult(null);
    setErrorMessage(null);
    setCopied(false);
    setStatus("idle");
  };

  return (
    <section
      aria-labelledby="first-link-wizard-heading"
      className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm"
    >
      <div className="mb-4">
        <h2
          id="first-link-wizard-heading"
          className="text-lg font-semibold text-slate-900"
        >
          Create Your First Trackable Link
        </h2>
        <p className="mt-1 text-sm text-slate-600">
          Upload a document (up to 50 MB) and generate a shareable link in under
          30 seconds.
        </p>
      </div>

      {status === "paywall" && (
        <div
          role="alert"
          aria-live="assertive"
          className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-4"
        >
          <h3 className="text-sm font-semibold text-amber-900">
            Plan Limit Reached
          </h3>
          <p className="mt-1 text-sm text-amber-800">{errorMessage}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {PAYMENT_PROVIDERS.map((provider) => (
              <button
                key={provider.id}
                type="button"
                onClick={() => onUpgradeClick?.(provider.id)}
                className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-slate-500"
              >
                {provider.label} ({provider.regionHint})
              </button>
            ))}
          </div>
        </div>
      )}

      {status === "error" && errorMessage && (
        <div
          role="alert"
          aria-live="assertive"
          className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800"
        >
          {errorMessage}
        </div>
      )}

      {status === "success" && result ? (
        <div
          role="status"
          aria-live="polite"
          className="rounded-lg border border-emerald-200 bg-emerald-50 p-4"
        >
          <h3 className="text-sm font-semibold text-emerald-900">
            Your Trackable Link Is Live
          </h3>
          <p className="mt-1 text-sm text-emerald-800">
            {result.documentTitle} ready in {result.timing.elapsedMs} ms.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <code className="rounded border border-emerald-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900">
              {result.shareUrl}
            </code>
            <button
              type="button"
              onClick={handleCopyShareUrl}
              className="rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              {copied ? "Copied" : "Copy Link"}
            </button>
            <button
              type="button"
              onClick={handleReset}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-slate-400"
            >
              Create Another
            </button>
          </div>
        </div>
      ) : (
        <form
          onSubmit={handleSubmit}
          aria-busy={status === "loading"}
          className="space-y-4"
        >
          <div>
            <label
              htmlFor="first-link-doc-title"
              className="block text-sm font-medium text-slate-700"
            >
              Document Title
            </label>
            <input
              id="first-link-doc-title"
              name="documentTitle"
              type="text"
              required
              maxLength={200}
              value={documentTitle}
              onChange={(e) => setDocumentTitle(e.target.value)}
              disabled={status === "loading"}
              placeholder="e.g., Seed Pitch Deck Q4"
              className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900 disabled:opacity-60"
            />
          </div>

          <div>
            <label
              htmlFor="first-link-file-input"
              className="block text-sm font-medium text-slate-700"
            >
              Select File (PDF, DOCX, PPTX — max 50 MB)
            </label>
            <input
              id="first-link-file-input"
              name="documentFile"
              type="file"
              onChange={handleFileChange}
              disabled={status === "loading"}
              className="mt-1 block w-full text-sm text-slate-600 file:mr-3 file:rounded-md file:border-0 file:bg-slate-100 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-slate-800 hover:file:bg-slate-200"
            />
            {fileName && (
              <p className="mt-1 text-xs text-slate-500">
                Selected: {fileName} ({Math.ceil(fileSizeBytes / 1024)} KB)
              </p>
            )}
          </div>

          <button
            type="submit"
            disabled={status === "loading"}
            className="inline-flex items-center justify-center rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-slate-500 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {status === "loading"
              ? "Creating Trackable Link..."
              : "Generate Trackable Link"}
          </button>
        </form>
      )}
    </section>
  );
}

export default FirstLinkWizard;
