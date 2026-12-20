"use client";

import { useCallback, useEffect, useState } from "react";

interface DealPassItem {
  id: string;
  teamId: string;
  dealId: string;
  skuCode: string;
  priceCents: number;
  currency: string;
  status: string;
  startsAt: string;
  expiresAt: string;
  annualUpgradeCreditCents: number;
  upgradedToAnnualAt: string | null;
  invoiceProviderRef: string | null;
  version: number;
}

interface UsageEventItem {
  id: string;
  passId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  eventHash: string;
  createdAt: string;
}

interface DealPassSummary {
  activePasses: number;
  upgradedPasses: number;
  cancelledPasses: number;
  expiredPasses: number;
  totalPriceCents: number;
  totalAvailableCreditCents: number;
  totalUsageUnits: number;
}

interface StatusPayload {
  teamId: string;
  degraded: boolean;
  circuitState: "CLOSED" | "OPEN" | "HALF_OPEN";
  summary: DealPassSummary;
  passes: DealPassItem[];
  usageEvents: UsageEventItem[];
}

const API_BASE = "/api/v2/docusend_papermaker/deal-pass-metering";

function formatUsd(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function makeIdempotencyKey(prefix: string): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function DealPassMeteringPanel({ teamId }: { teamId: string }) {
  const [data, setData] = useState<StatusPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [dealId, setDealId] = useState("");
  const [invoiceProviderRef, setInvoiceProviderRef] = useState("");

  const loadStatus = useCallback(async () => {
    if (!teamId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}`,
        { cache: "no-store" },
      );
      const body = await res.json();
      if (!res.ok) {
        setError(
          body?.message || `Failed to load deal passes (${res.status}).`,
        );
        return;
      }
      setData(body as StatusPayload);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Network error loading deal passes.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  async function handleCreatePass(e: React.FormEvent) {
    e.preventDefault();
    if (!dealId.trim()) {
      setError("Deal ID is required.");
      return;
    }
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(API_BASE, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": makeIdempotencyKey("create"),
        },
        body: JSON.stringify({
          teamId,
          dealId: dealId.trim(),
          invoiceProviderRef: invoiceProviderRef.trim() || null,
          idempotencyKey: makeIdempotencyKey("create"),
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        setError(body?.message || `Unable to issue pass (${res.status}).`);
        return;
      }
      setDealId("");
      setInvoiceProviderRef("");
      setNotice(
        "90-Day Deal Pass ($249.00) issued with PCI-free R20 signature.",
      );
      await loadStatus();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Network error issuing pass.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRecordUsage(passId: string) {
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const idemKey = makeIdempotencyKey("usage");
      const res = await fetch(API_BASE, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idemKey,
        },
        body: JSON.stringify({
          teamId,
          operation: "RECORD_USAGE",
          passId,
          units: 1,
          idempotencyKey: idemKey,
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        setError(body?.message || `Unable to record usage (${res.status}).`);
        return;
      }
      setNotice("Metered usage event appended to immutable ledger.");
      await loadStatus();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Network error recording usage.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleUpgradeToAnnual(pass: DealPassItem) {
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(API_BASE, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          teamId,
          action: "UPGRADE_TO_ANNUAL",
          passId: pass.id,
          version: pass.version,
          idempotencyKey: makeIdempotencyKey("upgrade"),
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        setError(body?.message || `Upgrade failed (${res.status}).`);
        return;
      }
      const credit = formatUsd(
        body?.appliedCreditCents ?? pass.annualUpgradeCreditCents,
      );
      setNotice(`Upgraded to Annual Plan with ${credit} auto-credit applied.`);
      await loadStatus();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Network error upgrading pass.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCancelPass(pass: DealPassItem) {
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(API_BASE, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          teamId,
          action: "CANCEL",
          passId: pass.id,
          version: pass.version,
          idempotencyKey: makeIdempotencyKey("cancel"),
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        setError(body?.message || `Cancel failed (${res.status}).`);
        return;
      }
      setNotice("Deal pass cancelled.");
      await loadStatus();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Network error cancelling pass.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeletePass(passId: string) {
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}&passId=${encodeURIComponent(passId)}`,
        { method: "DELETE" },
      );
      const body = await res.json();
      if (!res.ok) {
        setError(body?.message || `Delete failed (${res.status}).`);
        return;
      }
      setNotice("Deal pass and linked usage events permanently removed.");
      await loadStatus();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Network error deleting pass.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section
      className="space-y-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm"
      data-testid="deal-pass-metering-panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Per-Deal 90-Day Pass &amp; Usage Metering
          </h2>
          <p className="text-xs text-slate-600">
            $249 single-deal SKU with auto-upgrade credit toward annual plans
            and PCI-free Invoice Ninja (R20) HMAC-SHA256 metering.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadStatus()}
          disabled={loading || submitting}
          className="rounded border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Refresh
        </button>
      </div>

      {data?.degraded && (
        <div
          role="status"
          className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900"
        >
          Degraded mode active: metering circuit breaker is {data.circuitState}.
          Retry shortly.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800"
        >
          {error}
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-800"
        >
          {notice}
        </div>
      )}

      <form
        onSubmit={handleCreatePass}
        className="grid grid-cols-1 gap-2 rounded border border-slate-100 bg-slate-50 p-3 sm:grid-cols-3"
      >
        <input
          type="text"
          value={dealId}
          onChange={(e) => setDealId(e.target.value)}
          placeholder="Deal ID (e.g. deal_acme_01)"
          aria-label="Deal ID"
          className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
          required
        />
        <input
          type="text"
          value={invoiceProviderRef}
          onChange={(e) => setInvoiceProviderRef(e.target.value)}
          placeholder="Invoice Ninja ref (PCI-free, optional)"
          aria-label="Invoice Ninja reference"
          className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
        />
        <button
          type="submit"
          disabled={submitting}
          className="rounded bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {submitting ? "Processing..." : "Issue $249 90-Day Pass"}
        </button>
      </form>

      {data && (
        <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
          <div className="rounded border border-slate-200 p-2">
            <div className="text-slate-500">Active Passes</div>
            <div className="text-base font-semibold text-slate-900">
              {data.summary.activePasses}
            </div>
          </div>
          <div className="rounded border border-slate-200 p-2">
            <div className="text-slate-500">Upgrade Credit</div>
            <div className="text-base font-semibold text-slate-900">
              {formatUsd(data.summary.totalAvailableCreditCents)}
            </div>
          </div>
          <div className="rounded border border-slate-200 p-2">
            <div className="text-slate-500">Metered Units</div>
            <div className="text-base font-semibold text-slate-900">
              {data.summary.totalUsageUnits}
            </div>
          </div>
          <div className="rounded border border-slate-200 p-2">
            <div className="text-slate-500">Upgraded</div>
            <div className="text-base font-semibold text-slate-900">
              {data.summary.upgradedPasses}
            </div>
          </div>
        </div>
      )}

      {loading ? (
        <p className="py-6 text-center text-sm text-slate-500">
          Loading deal passes...
        </p>
      ) : !data || data.passes.length === 0 ? (
        <p className="rounded border border-dashed border-slate-300 py-6 text-center text-sm text-slate-500">
          No 90-day deal passes issued yet for this team.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-2 pr-2">Deal</th>
                <th className="py-2 pr-2">Status</th>
                <th className="py-2 pr-2">Price</th>
                <th className="py-2 pr-2">Credit</th>
                <th className="py-2 pr-2">Expires</th>
                <th className="py-2 pr-2">Ver</th>
                <th className="py-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.passes.map((pass) => (
                <tr key={pass.id}>
                  <td className="py-2 pr-2 font-medium text-slate-900">
                    {pass.dealId}
                    {pass.invoiceProviderRef && (
                      <div className="text-[11px] font-normal text-slate-500">
                        Ref: {pass.invoiceProviderRef}
                      </div>
                    )}
                  </td>
                  <td className="py-2 pr-2">{pass.status}</td>
                  <td className="py-2 pr-2">{formatUsd(pass.priceCents)}</td>
                  <td className="py-2 pr-2">
                    {formatUsd(pass.annualUpgradeCreditCents)}
                  </td>
                  <td className="py-2 pr-2">
                    {new Date(pass.expiresAt).toLocaleDateString()}
                  </td>
                  <td className="py-2 pr-2">v{pass.version}</td>
                  <td className="flex flex-wrap gap-1 py-2">
                    {pass.status === "ACTIVE" && (
                      <>
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => void handleRecordUsage(pass.id)}
                          className="rounded border border-slate-300 px-2 py-0.5 text-[11px] hover:bg-slate-50 disabled:opacity-50"
                        >
                          +1 Usage
                        </button>
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => void handleUpgradeToAnnual(pass)}
                          className="rounded border border-indigo-300 bg-indigo-50 px-2 py-0.5 text-[11px] text-indigo-800 hover:bg-indigo-100 disabled:opacity-50"
                        >
                          Upgrade Annual
                        </button>
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => void handleCancelPass(pass)}
                          className="rounded border border-amber-300 px-2 py-0.5 text-[11px] text-amber-800 hover:bg-amber-50 disabled:opacity-50"
                        >
                          Cancel
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleDeletePass(pass.id)}
                      className="rounded border border-red-300 px-2 py-0.5 text-[11px] text-red-700 hover:bg-red-50 disabled:opacity-50"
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
