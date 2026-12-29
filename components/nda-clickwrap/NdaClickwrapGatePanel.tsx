"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  type AuditChainVerificationResult,
  type GateEvaluationResult,
  type NdaClickwrapPolicyRecord,
} from "../../lib/nda-clickwrap/types.ts";

export interface NdaClickwrapGatePanelProps {
  teamId: string;
  policyId: string;
  signerEmail: string;
  ndaBodyText?: string;
  apiBaseUrl?: string;
  onGateUnlocked?: (receiptId: string) => void;
}

interface PolicyDetailPayload {
  policy: NdaClickwrapPolicyRecord;
  chainVerification: AuditChainVerificationResult;
  receiptCount: number;
}

const DEFAULT_API_BASE =
  "/api/v2/docusend_papermaker/inline-r33-nda-clickwrap-gate";

export function NdaClickwrapGatePanel({
  teamId,
  policyId,
  signerEmail,
  ndaBodyText = "By accepting this Non-Disclosure Agreement, you agree to maintain strict confidentiality over all shared materials and proprietary information.",
  apiBaseUrl = DEFAULT_API_BASE,
  onGateUnlocked,
}: NdaClickwrapGatePanelProps) {
  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [detail, setDetail] = useState<PolicyDetailPayload | null>(null);
  const [evaluation, setEvaluation] = useState<GateEvaluationResult | null>(
    null,
  );
  const [scrolledToBottom, setScrolledToBottom] = useState<boolean>(false);
  const [consentChecked, setConsentChecked] = useState<boolean>(false);

  const fetchGateState = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const detailUrl = `${apiBaseUrl}?teamId=${encodeURIComponent(
        teamId,
      )}&policyId=${encodeURIComponent(policyId)}`;
      const evalUrl = `${detailUrl}&action=evaluate&signerEmail=${encodeURIComponent(
        signerEmail,
      )}`;

      const [detailRes, evalRes] = await Promise.all([
        fetch(detailUrl, { method: "GET", cache: "no-store" }),
        fetch(evalUrl, { method: "GET", cache: "no-store" }),
      ]);

      if (detailRes.status === 404) {
        setDetail(null);
        setEvaluation(null);
        return;
      }

      if (!detailRes.ok) {
        const errBody = (await detailRes.json().catch(() => ({}))) as {
          error?: string;
        };
        throw new Error(
          errBody.error ?? `Failed to load NDA policy (${detailRes.status})`,
        );
      }

      const detailJson = (await detailRes.json()) as PolicyDetailPayload;
      setDetail(detailJson);

      if (evalRes.ok) {
        const evalJson = (await evalRes.json()) as {
          evaluation: GateEvaluationResult;
        };
        setEvaluation(evalJson.evaluation);
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Unable to load NDA clickwrap gate",
      );
    } finally {
      setLoading(false);
    }
  }, [apiBaseUrl, policyId, signerEmail, teamId]);

  useEffect(() => {
    void fetchGateState();
  }, [fetchGateState]);

  const handleScroll = (event: React.UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 8) {
      setScrolledToBottom(true);
    }
  };

  const handleAccept = async () => {
    if (!detail) {
      return;
    }
    setSubmitting(true);
    setErrorMessage(null);
    try {
      const res = await fetch(apiBaseUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          action: "accept",
          teamId,
          policyId,
          signerEmail,
          scrolledToBottom: detail.policy.requireFullScroll
            ? scrolledToBottom
            : true,
        }),
      });

      const body = (await res.json().catch(() => ({}))) as {
        receipt?: { id: string };
        error?: string;
      };

      if (!res.ok) {
        throw new Error(body.error ?? `Acceptance failed (${res.status})`);
      }

      await fetchGateState();
      if (body.receipt?.id && onGateUnlocked) {
        onGateUnlocked(body.receipt.id);
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to record NDA acceptance",
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <section
        aria-label="NDA Clickwrap Gate"
        aria-busy="true"
        role="status"
        className="rounded-lg border border-slate-200 p-6 text-sm text-slate-600"
      >
        Loading NDA clickwrap policy and verifying audit chain...
      </section>
    );
  }

  if (errorMessage) {
    return (
      <section
        aria-label="NDA Clickwrap Gate Error"
        role="alert"
        className="rounded-lg border border-red-300 bg-red-50 p-6 text-sm text-red-800"
      >
        <p className="font-semibold">NDA Gate Unavailable</p>
        <p className="mt-1">{errorMessage}</p>
        <button
          type="button"
          onClick={() => void fetchGateState()}
          className="mt-3 rounded bg-red-700 px-3 py-1.5 text-white hover:bg-red-800"
        >
          Retry Verification
        </button>
      </section>
    );
  }

  if (!detail) {
    return (
      <section
        aria-label="NDA Clickwrap Gate Empty"
        className="rounded-lg border border-slate-200 bg-slate-50 p-6 text-sm text-slate-700"
      >
        No NDA clickwrap policy is configured for this document.
      </section>
    );
  }

  const { policy, chainVerification, receiptCount } = detail;
  const isUnlocked = Boolean(evaluation?.allowed);
  const canSubmit =
    !submitting &&
    policy.status === "ACTIVE" &&
    chainVerification.valid &&
    consentChecked &&
    (!policy.requireFullScroll || scrolledToBottom);

  return (
    <section
      aria-label="NDA Clickwrap Gate"
      className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            {policy.ndaTitle}
          </h2>
          <p className="text-xs text-slate-500">
            Policy v{policy.version} &middot; SHA-256{" "}
            <code>{policy.ndaBodySha256.slice(0, 12)}...</code>
          </p>
        </div>
        <div className="flex items-center gap-2" aria-live="polite">
          <span
            className={`rounded-full px-2.5 py-1 text-xs font-medium ${
              policy.status === "ACTIVE"
                ? "bg-emerald-100 text-emerald-800"
                : "bg-amber-100 text-amber-800"
            }`}
          >
            Status: {policy.status}
          </span>
          <span
            data-testid="chain-verification-indicator"
            className={`rounded-full px-2.5 py-1 text-xs font-medium ${
              chainVerification.valid
                ? "bg-blue-100 text-blue-800"
                : "bg-red-100 text-red-800"
            }`}
          >
            {chainVerification.valid
              ? `Audit Chain Verified (${receiptCount})`
              : "Audit Chain Tampered"}
          </span>
        </div>
      </header>

      {isUnlocked ? (
        <div
          role="status"
          aria-live="polite"
          className="mt-4 rounded-md border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900"
        >
          Access unlocked. Verified NDA acceptance receipt{" "}
          <code>{evaluation?.receiptId}</code> is recorded on the tamper-evident
          ledger.
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          <div
            tabIndex={0}
            role="region"
            aria-label="NDA Agreement Text"
            onScroll={handleScroll}
            className="max-h-48 overflow-y-auto rounded border border-slate-200 bg-slate-50 p-4 text-sm leading-relaxed text-slate-700"
          >
            <p>{ndaBodyText}</p>
          </div>

          {policy.requireFullScroll && !scrolledToBottom && (
            <p className="text-xs text-slate-600" id="nda-scroll-hint">
              Scroll to the bottom of the agreement text to enable acceptance.
            </p>
          )}

          <label className="flex items-start gap-2 text-sm text-slate-800">
            <input
              type="checkbox"
              checked={consentChecked}
              onChange={(e) => setConsentChecked(e.target.checked)}
              aria-describedby={
                policy.requireFullScroll ? "nda-scroll-hint" : undefined
              }
              className="mt-1 h-4 w-4 rounded border-slate-300"
            />
            <span>
              I ({signerEmail}) have read and agree to the terms of this NDA.
            </span>
          </label>

          <button
            type="button"
            disabled={!canSubmit}
            onClick={() => void handleAccept()}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            {submitting
              ? "Recording Acceptance..."
              : "Accept NDA & Unlock Gate"}
          </button>
        </div>
      )}
    </section>
  );
}

export default NdaClickwrapGatePanel;
