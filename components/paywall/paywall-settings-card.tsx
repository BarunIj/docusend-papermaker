"use client";

import React, { useEffect, useState } from "react";

type PaywallProvider = "STRIPE_CONNECT" | "GUMROAD" | "LEMON_SQUEEZY";
type PaywallBillingInterval = "ONE_TIME" | "MONTHLY" | "YEARLY";

interface PaywallRevenueSummary {
  linkId: string;
  currency: string;
  totalGrossCents: number;
  totalPlatformFeeCents: number;
  totalNetCents: number;
  activeBuyers: number;
  refundedCount: number;
  revokedCount: number;
  pendingCount: number;
}

interface PaywallSettingsCardProps {
  linkId: string;
  onSaved?: () => void;
}

function formatMoney(cents: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: currency || "USD",
    }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency || "USD"}`;
  }
}

export function PaywallSettingsCard({
  linkId,
  onSaved,
}: PaywallSettingsCardProps) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [provider, setProvider] = useState<PaywallProvider>("STRIPE_CONNECT");
  const [priceDollars, setPriceDollars] = useState("29.00");
  const [currency, setCurrency] = useState("USD");
  const [billingInterval, setBillingInterval] =
    useState<PaywallBillingInterval>("ONE_TIME");
  const [platformFeeBps, setPlatformFeeBps] = useState(300);
  const [stripeConnectAccountId, setStripeConnectAccountId] = useState("");
  const [externalProductId, setExternalProductId] = useState("");
  const [headline, setHeadline] = useState("");
  const [description, setDescription] = useState("");
  const [revenue, setRevenue] = useState<PaywallRevenueSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(
          `/api/v2/paywall/links/${encodeURIComponent(linkId)}`,
          { method: "GET", credentials: "include" },
        );
        const json = await res.json();
        if (!res.ok) {
          throw new Error(
            json?.error?.message || "Failed to load paywall settings",
          );
        }
        if (cancelled) return;
        const cfg = json?.data?.config;
        if (cfg) {
          setEnabled(Boolean(cfg.enabled));
          setProvider(cfg.provider || "STRIPE_CONNECT");
          setPriceDollars((Number(cfg.priceCents || 2900) / 100).toFixed(2));
          setCurrency(cfg.currency || "USD");
          setBillingInterval(cfg.billingInterval || "ONE_TIME");
          setPlatformFeeBps(Number(cfg.platformFeeBps || 300));
          setStripeConnectAccountId(cfg.stripeConnectAccountId || "");
          setExternalProductId(cfg.externalProductId || "");
          setHeadline(cfg.headline || "");
          setDescription(cfg.description || "");
        }
        setRevenue(json?.data?.revenue || null);
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : "Unable to load paywall settings",
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [linkId]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSuccessMessage(null);

    const parsedDollars = Number.parseFloat(priceDollars);
    if (!Number.isFinite(parsedDollars) || parsedDollars < 1) {
      setSaving(false);
      setError("Price must be at least 1.00.");
      return;
    }

    try {
      const payload = {
        enabled,
        provider,
        priceCents: Math.round(parsedDollars * 100),
        currency: currency.trim().toUpperCase(),
        billingInterval,
        platformFeeBps,
        stripeConnectAccountId:
          provider === "STRIPE_CONNECT" && stripeConnectAccountId.trim()
            ? stripeConnectAccountId.trim()
            : null,
        externalProductId:
          provider !== "STRIPE_CONNECT" && externalProductId.trim()
            ? externalProductId.trim()
            : null,
        headline: headline.trim() || null,
        description: description.trim() || null,
      };
      const res = await fetch(
        `/api/v2/paywall/links/${encodeURIComponent(linkId)}`,
        {
          method: "PUT",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      const json = await res.json();
      if (!res.ok) {
        throw new Error(
          json?.error?.message || "Failed to save paywall settings",
        );
      }
      setSuccessMessage("Pay-to-View settings saved.");
      if (onSaved) onSaved();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to save paywall settings",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      aria-label="Pay-to-View Monetization Settings"
      className="rounded-lg border border-gray-200 bg-white p-5 shadow-sm"
    >
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h3 className="text-base font-semibold text-gray-900">
            Pay-to-View Link &amp; Paid Data Room
          </h3>
          <p className="text-sm text-gray-600">
            Gate access behind verified Stripe Connect checkout or Gumroad
            license keys.
          </p>
        </div>
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium text-gray-800">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            disabled={loading || saving}
            className="h-4 w-4 rounded border-gray-300"
          />
          Enable Paywall
        </label>
      </div>

      {revenue && (
        <div className="mb-5 grid grid-cols-2 gap-3 rounded-md bg-gray-50 p-3 text-sm sm:grid-cols-4">
          <div>
            <div className="text-xs text-gray-500">Gross Revenue</div>
            <div className="font-semibold text-gray-900">
              {formatMoney(revenue.totalGrossCents, revenue.currency)}
            </div>
          </div>
          <div>
            <div className="text-xs text-gray-500">Net Payout</div>
            <div className="font-semibold text-emerald-700">
              {formatMoney(revenue.totalNetCents, revenue.currency)}
            </div>
          </div>
          <div>
            <div className="text-xs text-gray-500">Active Buyers</div>
            <div className="font-semibold text-gray-900">
              {revenue.activeBuyers}
            </div>
          </div>
          <div>
            <div className="text-xs text-gray-500">Refunded / Revoked</div>
            <div className="font-semibold text-gray-900">
              {revenue.refundedCount + revenue.revokedCount}
            </div>
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mb-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
        >
          {error}
        </div>
      )}
      {successMessage && (
        <div
          role="status"
          className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800"
        >
          {successMessage}
        </div>
      )}

      <form onSubmit={handleSave} className="space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <label className="block text-sm">
            <span className="font-medium text-gray-700">Provider</span>
            <select
              value={provider}
              onChange={(e) => setProvider(e.target.value as PaywallProvider)}
              disabled={loading || saving}
              className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
            >
              <option value="STRIPE_CONNECT">Stripe Connect Express</option>
              <option value="GUMROAD">Gumroad License Key</option>
              <option value="LEMON_SQUEEZY" disabled>
                Lemon Squeezy (unavailable)
              </option>
            </select>
          </label>

          <label className="block text-sm">
            <span className="font-medium text-gray-700">
              Price ({currency})
            </span>
            <input
              type="number"
              min="1"
              step="0.01"
              value={priceDollars}
              onChange={(e) => setPriceDollars(e.target.value)}
              disabled={loading || saving}
              className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
            />
          </label>

          <label className="block text-sm">
            <span className="font-medium text-gray-700">Billing Interval</span>
            <select
              value={billingInterval}
              onChange={(e) =>
                setBillingInterval(e.target.value as PaywallBillingInterval)
              }
              disabled={loading || saving}
              className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
            >
              <option value="ONE_TIME">One-Time Access</option>
              <option value="MONTHLY" disabled>
                Monthly subscription (unavailable)
              </option>
              <option value="YEARLY" disabled>
                Yearly subscription (unavailable)
              </option>
            </select>
          </label>
        </div>

        {provider === "STRIPE_CONNECT" ? (
          <label className="block text-sm">
            <span className="font-medium text-gray-700">
              Stripe Connect Account ID
            </span>
            <input
              type="text"
              placeholder="acct_1234567890"
              value={stripeConnectAccountId}
              onChange={(e) => setStripeConnectAccountId(e.target.value)}
              disabled={loading || saving}
              className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
            />
          </label>
        ) : (
          <label className="block text-sm">
            <span className="font-medium text-gray-700">
              External Product ID ({provider})
            </span>
            <input
              type="text"
              placeholder="prod_or_gumroad_id"
              value={externalProductId}
              onChange={(e) => setExternalProductId(e.target.value)}
              disabled={loading || saving}
              className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
            />
          </label>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="font-medium text-gray-700">Paywall Headline</span>
            <input
              type="text"
              placeholder="Unlock Full Investor Data Room"
              value={headline}
              onChange={(e) => setHeadline(e.target.value)}
              disabled={loading || saving}
              className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
            />
          </label>

          <label className="block text-sm">
            <span className="font-medium text-gray-700">
              Platform Fee ({(platformFeeBps / 100).toFixed(1)}%)
            </span>
            <input
              type="number"
              min={200}
              max={500}
              step={50}
              value={platformFeeBps}
              onChange={(e) => setPlatformFeeBps(Number(e.target.value))}
              disabled={loading || saving}
              className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
            />
          </label>
        </div>

        <label className="block text-sm">
          <span className="font-medium text-gray-700">Description</span>
          <textarea
            rows={2}
            placeholder="Includes audited financial model, legal annex, and updates."
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            disabled={loading || saving}
            className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
          />
        </label>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={loading || saving}
            className="rounded-md bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800 disabled:opacity-50"
          >
            {saving ? "Saving..." : "Save Paywall Settings"}
          </button>
        </div>
      </form>
    </section>
  );
}
