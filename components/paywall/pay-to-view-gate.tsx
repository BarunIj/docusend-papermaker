"use client";

import React, { useEffect, useState } from "react";

interface PublicPaywallConfig {
  provider: "STRIPE_CONNECT" | "GUMROAD" | "LEMON_SQUEEZY";
  priceCents: number;
  currency: string;
  billingInterval: string;
  headline: string | null;
  description: string | null;
}

interface PayToViewGateProps {
  linkId: string;
  onUnlocked?: () => void;
  children?: React.ReactNode;
}

function formatPrice(cents: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: currency || "USD",
    }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency || "USD"}`;
  }
}

export function PayToViewGate({
  linkId,
  onUnlocked,
  children,
}: PayToViewGateProps) {
  const [retry, setRetry] = useState(0);
  const [checking, setChecking] = useState(true);
  const [hasAccess, setHasAccess] = useState(false);
  const [config, setConfig] = useState<PublicPaywallConfig | null>(null);
  const [buyerEmail, setBuyerEmail] = useState("");
  const [gumroadLicenseKey, setGumroadLicenseKey] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function checkAccess() {
      setHasAccess(false);
      setChecking(true);
      setError(null);
      try {
        const res = await fetch(
          `/api/v2/paywall/checkout?linkId=${encodeURIComponent(linkId)}`,
          { method: "GET", credentials: "include" },
        );
        const json = await res.json();
        if (!res.ok) {
          throw new Error(json?.error?.message || "Unable to verify access");
        }
        if (cancelled) return;
        const data = json?.data;
        setConfig(data?.config || null);
        if (data?.hasAccess) {
          setHasAccess(true);
          onUnlocked?.();
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : "Failed to check document access",
          );
        }
      } finally {
        if (!cancelled) setChecking(false);
      }
    }
    checkAccess();
    return () => {
      cancelled = true;
    };
  }, [linkId, onUnlocked, retry]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);

    try {
      const origin =
        typeof window !== "undefined" ? window.location.origin : "";
      const currentUrl =
        typeof window !== "undefined" ? window.location.href : origin;

      const body: Record<string, string> = {
        linkId,
        buyerEmail: buyerEmail.trim(),
      };
      if (config?.provider === "GUMROAD") {
        body.gumroadLicenseKey = gumroadLicenseKey.trim();
      } else {
        body.successUrl = `${currentUrl}${currentUrl.includes("?") ? "&" : "?"}paywall=success`;
        body.cancelUrl = `${currentUrl}${currentUrl.includes("?") ? "&" : "?"}paywall=cancelled`;
      }

      const res = await fetch("/api/v2/paywall/checkout", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error?.message || "Payment verification failed");
      }

      if (json?.data?.mode === "unlocked") {
        setHasAccess(true);
        onUnlocked?.();
        return;
      }
      if (json?.data?.checkoutUrl && typeof window !== "undefined") {
        window.location.assign(json.data.checkoutUrl);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to start checkout. Please try again.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (checking) {
    return (
      <div
        role="status"
        className="flex min-h-[240px] items-center justify-center rounded-lg border border-gray-200 bg-white p-6 text-sm text-gray-600"
      >
        Verifying access...
      </div>
    );
  }

  if (
    !hasAccess &&
    ((error && !config) ||
      (typeof window !== "undefined" &&
        new URLSearchParams(window.location.search).get("paywall") ===
          "success"))
  ) {
    return (
      <section className="mx-auto max-w-md p-6">
        <p role="status">{error ?? "Waiting for payment confirmation."}</p>
        <button
          type="button"
          className="underline"
          onClick={() => setRetry((n) => n + 1)}
        >
          Check access again
        </button>
      </section>
    );
  }
  if (hasAccess) {
    return <>{children}</>;
  }

  return (
    <div className="mx-auto max-w-md rounded-xl border border-gray-200 bg-white p-6 shadow-md">
      <h2 className="text-lg font-semibold text-gray-900">
        {config?.headline || "Unlock Protected Content"}
      </h2>
      {config?.description && (
        <p className="mt-1 text-sm text-gray-600">{config.description}</p>
      )}
      {config && (
        <div className="mt-4 rounded-md bg-gray-50 px-4 py-3 text-center">
          <span className="text-2xl font-bold text-gray-900">
            {formatPrice(config.priceCents, config.currency)}
          </span>
          <span className="ml-2 text-xs uppercase tracking-wide text-gray-500">
            {config.billingInterval === "ONE_TIME"
              ? "one-time"
              : config.billingInterval.toLowerCase()}
          </span>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mt-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
        >
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="mt-5 space-y-4">
        <label className="block text-sm">
          <span className="font-medium text-gray-700">Email Address</span>
          <input
            type="email"
            required
            autoComplete="email"
            placeholder="you@company.com"
            value={buyerEmail}
            onChange={(e) => setBuyerEmail(e.target.value)}
            disabled={submitting}
            className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
          />
        </label>

        {config?.provider === "GUMROAD" && (
          <label className="block text-sm">
            <span className="font-medium text-gray-700">
              Gumroad License Key
            </span>
            <input
              type="text"
              required
              placeholder="XXXXXXXX-XXXXXXXX-XXXXXXXX-XXXXXXXX"
              value={gumroadLicenseKey}
              onChange={(e) => setGumroadLicenseKey(e.target.value)}
              disabled={submitting}
              className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
            />
          </label>
        )}

        <button
          type="submit"
          disabled={submitting}
          className="w-full rounded-md bg-gray-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-gray-800 disabled:opacity-50"
        >
          {submitting
            ? "Processing..."
            : config?.provider === "GUMROAD"
              ? "Verify License & Unlock"
              : "Continue to Secure Checkout"}
        </button>
      </form>
    </div>
  );
}
