"use client";

import React, { useCallback, useEffect, useState } from "react";
import type {
  BrandedEmailDeliveryRecord,
  BrandedEmailDirection,
  BrandedEmailListResult,
  BrandedEmailStatus,
} from "@/lib/branded-email/types";

const API_BASE_PATH = "/api/v2/docusend_papermaker/branded-email";

const STATUS_OPTIONS: BrandedEmailStatus[] = [
  "QUEUED",
  "DELIVERED",
  "BOUNCED",
  "DEGRADED",
];

function buildIdempotencyKey(): string {
  const suffix = Math.random().toString(36).slice(2, 10);
  return `r25-${Date.now().toString(36)}-${suffix}`;
}

function getStatusBadgeClasses(status: BrandedEmailStatus): string {
  switch (status) {
    case "DELIVERED":
      return "bg-emerald-100 text-emerald-800 border-emerald-200";
    case "BOUNCED":
      return "bg-rose-100 text-rose-800 border-rose-200";
    case "DEGRADED":
      return "bg-amber-100 text-amber-900 border-amber-300";
    case "QUEUED":
    default:
      return "bg-sky-100 text-sky-800 border-sky-200";
  }
}

export interface BrandedEmailPanelProps {
  teamId: string;
}

export function BrandedEmailPanel({ teamId }: BrandedEmailPanelProps) {
  const [items, setItems] = useState<BrandedEmailDeliveryRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [mutatingId, setMutatingId] = useState<string | null>(null);
  const [degraded, setDegraded] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);

  const [senderDomain, setSenderDomain] = useState<string>("mail.signet.io");
  const [recipientEmail, setRecipientEmail] = useState<string>("");
  const [direction, setDirection] = useState<BrandedEmailDirection>("OUTBOUND");
  const [subject, setSubject] = useState<string>("");
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() =>
    buildIdempotencyKey(),
  );

  const loadDeliveries = useCallback(async () => {
    if (!teamId.trim()) {
      setLoading(false);
      setError("A valid teamId is required to load branded email deliveries.");
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const url = `${API_BASE_PATH}?teamId=${encodeURIComponent(teamId)}`;
      const response = await fetch(url, {
        method: "GET",
        credentials: "include",
        headers: {
          Accept: "application/json",
        },
        cache: "no-store",
      });

      const data =
        (await response.json()) as Partial<BrandedEmailListResult> & {
          message?: string;
          error?: string;
        };

      if (!response.ok) {
        throw new Error(
          data.message ??
            data.error ??
            `Failed to load deliveries (HTTP ${response.status}).`,
        );
      }

      const nextItems = Array.isArray(data.items) ? data.items : [];
      setItems(nextItems);
      setDegraded(
        Boolean(data.degraded) ||
          nextItems.some((item) => item.status === "DEGRADED"),
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to load branded email deliveries.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadDeliveries();
  }, [loadDeliveries]);

  async function handleCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    setSuccessNotice(null);

    try {
      const response = await fetch(API_BASE_PATH, {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        cache: "no-store",
        body: JSON.stringify({
          teamId,
          idempotencyKey: idempotencyKey.trim(),
          senderDomain: senderDomain.trim(),
          recipientEmail: recipientEmail.trim(),
          direction,
          payloadJson: subject.trim() ? { subject: subject.trim() } : {},
        }),
      });

      const data = (await response.json()) as {
        record?: BrandedEmailDeliveryRecord;
        deduplicated?: boolean;
        degraded?: boolean;
        message?: string;
        error?: string;
      };

      if (!response.ok) {
        throw new Error(
          data.message ??
            data.error ??
            `Failed to dispatch branded email (HTTP ${response.status}).`,
        );
      }

      if (data.record) {
        const createdRecord = data.record;
        setItems((prev) => {
          const exists = prev.some((item) => item.id === createdRecord.id);
          if (exists) {
            return prev.map((item) =>
              item.id === createdRecord.id ? createdRecord : item,
            );
          }
          return [createdRecord, ...prev];
        });
      }

      if (data.degraded) {
        setDegraded(true);
      }

      setSuccessNotice(
        data.deduplicated
          ? "Idempotent replay returned existing signed delivery."
          : data.degraded
            ? "Delivery logged in DEGRADED state while edge relay circuit is open."
            : "Signed DKIM/MTA-STS delivery queued successfully.",
      );
      setRecipientEmail("");
      setSubject("");
      setIdempotencyKey(buildIdempotencyKey());
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to dispatch email.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleStatusUpdate(
    record: BrandedEmailDeliveryRecord,
    nextStatus: BrandedEmailStatus,
  ) {
    if (record.status === nextStatus) return;

    setMutatingId(record.id);
    setError(null);
    setSuccessNotice(null);

    try {
      const response = await fetch(API_BASE_PATH, {
        method: "PATCH",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        cache: "no-store",
        body: JSON.stringify({
          teamId,
          id: record.id,
          status: nextStatus,
          expectedVersion: record.version,
        }),
      });

      const data = (await response.json()) as {
        record?: BrandedEmailDeliveryRecord;
        message?: string;
        error?: string;
      };

      if (!response.ok) {
        throw new Error(
          data.message ??
            data.error ??
            `Failed to update delivery status (HTTP ${response.status}).`,
        );
      }

      if (data.record) {
        const updatedRecord = data.record;
        setItems((prev) => {
          const next = prev.map((item) =>
            item.id === updatedRecord.id ? updatedRecord : item,
          );
          setDegraded(next.some((item) => item.status === "DEGRADED"));
          return next;
        });
      }

      setSuccessNotice(
        `Updated delivery status to ${nextStatus} (v${record.version + 1}).`,
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Failed to update delivery status.",
      );
    } finally {
      setMutatingId(null);
    }
  }

  async function handleDelete(record: BrandedEmailDeliveryRecord) {
    setMutatingId(record.id);
    setError(null);
    setSuccessNotice(null);

    try {
      const response = await fetch(API_BASE_PATH, {
        method: "DELETE",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        cache: "no-store",
        body: JSON.stringify({
          teamId,
          id: record.id,
          expectedVersion: record.version,
        }),
      });

      const data = (await response.json()) as {
        deleted?: boolean;
        message?: string;
        error?: string;
      };

      if (!response.ok) {
        throw new Error(
          data.message ??
            data.error ??
            `Failed to delete delivery (HTTP ${response.status}).`,
        );
      }

      setItems((prev) => {
        const next = prev.filter((item) => item.id !== record.id);
        setDegraded(next.some((item) => item.status === "DEGRADED"));
        return next;
      });
      setSuccessNotice("Deleted branded email delivery record.");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to delete delivery.",
      );
    } finally {
      setMutatingId(null);
    }
  }

  return (
    <section
      className="space-y-5 rounded-xl border border-slate-200 bg-white p-6 shadow-sm"
      aria-label="Branded Email Edge and Inbound Reply Pipe"
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            R35-F26 &middot; Branded Email Edge &amp; Inbound Reply Pipe
          </p>
          <h2 className="text-lg font-semibold text-slate-900">
            Signed DKIM / MTA-STS Delivery Log
          </h2>
        </div>
        <button
          type="button"
          onClick={() => void loadDeliveries()}
          disabled={loading}
          className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          {loading ? "Refreshing..." : "Refresh"}
        </button>
      </header>

      {degraded && (
        <div
          role="status"
          className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          <strong>Degraded Edge Relay Mode:</strong> One or more deliveries are
          queued in <code>DEGRADED</code> state or the sliding-window circuit
          breaker is open. Messages remain durably logged with HMAC-SHA256 DKIM
          digests for recovery.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-lg border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-800"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void loadDeliveries()}
            className="rounded border border-rose-300 bg-white px-2.5 py-1 text-xs font-medium text-rose-800 hover:bg-rose-100"
          >
            Retry
          </button>
        </div>
      )}

      {successNotice && (
        <div
          role="status"
          className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
        >
          {successNotice}
        </div>
      )}

      <form
        onSubmit={handleCreate}
        className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 md:grid-cols-2"
      >
        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700">
          Sender Domain
          <input
            type="text"
            required
            value={senderDomain}
            onChange={(e) => setSenderDomain(e.target.value)}
            placeholder="mail.acme.com"
            className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
          />
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700">
          Recipient Email
          <input
            type="email"
            required
            value={recipientEmail}
            onChange={(e) => setRecipientEmail(e.target.value)}
            placeholder="counterparty@example.com"
            className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
          />
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700">
          Direction
          <select
            value={direction}
            onChange={(e) =>
              setDirection(e.target.value as BrandedEmailDirection)
            }
            className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
          >
            <option value="OUTBOUND">OUTBOUND</option>
            <option value="INBOUND_REPLY">INBOUND_REPLY</option>
          </select>
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700">
          Idempotency Key
          <input
            type="text"
            required
            minLength={4}
            value={idempotencyKey}
            onChange={(e) => setIdempotencyKey(e.target.value)}
            className="rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900"
          />
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-slate-700 md:col-span-2">
          Subject / Thread Note (optional)
          <input
            type="text"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="Signed NDA delivery or inbound reply thread"
            className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
          />
        </label>

        <div className="md:col-span-2 flex justify-end">
          <button
            type="submit"
            disabled={submitting}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? "Signing & Dispatching..." : "Dispatch Signed Email"}
          </button>
        </div>
      </form>

      {loading ? (
        <div
          aria-busy="true"
          className="rounded-lg border border-slate-200 p-8 text-center text-sm text-slate-500"
        >
          Loading branded email delivery logs...
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">
          No branded email deliveries recorded for this team yet. Dispatch a
          signed outbound email or log an inbound reply above.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200">
          <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Domain / Recipient</th>
                <th className="px-4 py-2.5">Direction</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">DKIM / Audit</th>
                <th className="px-4 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 bg-white">
              {items.map((item) => {
                const isBusy = mutatingId === item.id;
                return (
                  <tr key={item.id}>
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900">
                        {item.senderDomain}
                      </div>
                      <div className="text-xs text-slate-600">
                        {item.recipientEmail}
                      </div>
                      <div className="font-mono text-[11px] text-slate-400">
                        key: {item.idempotencyKey} &middot; {item.enqueueMs}ms
                        &middot; v{item.version}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-700">
                        {item.direction}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-block rounded-full border px-2.5 py-0.5 text-xs font-medium ${getStatusBadgeClasses(item.status)}`}
                      >
                        {item.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] text-slate-500">
                      <div title={item.dkimSignature}>
                        dkim: {item.dkimSignature.slice(0, 26)}...
                      </div>
                      <div title={item.auditChecksum}>
                        audit: {item.auditChecksum.slice(0, 24)}...
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-2">
                        <select
                          aria-label={`Update status for ${item.recipientEmail}`}
                          value={item.status}
                          disabled={isBusy}
                          onChange={(e) =>
                            void handleStatusUpdate(
                              item,
                              e.target.value as BrandedEmailStatus,
                            )
                          }
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800 disabled:opacity-50"
                        >
                          {STATUS_OPTIONS.map((statusOption) => (
                            <option key={statusOption} value={statusOption}>
                              {statusOption}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDelete(item)}
                          className="rounded border border-rose-200 px-2 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export default BrandedEmailPanel;
