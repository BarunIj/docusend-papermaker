"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  CLOUDEVENTS_OUTBOX_EVENT_TYPE,
  OUTBOX_STATUSES,
  type CloudEventsOutboxDTO,
  type OutboxStatus,
  type OutboxTransitionAction,
} from "@/lib/cloudevents-outbox/types";

export interface CloudEventsOutboxPanelProps {
  teamId: string;
}

const API_BASE = "/api/v2/docusend_papermaker/cloudevents-outbox";

function statusBadgeClasses(status: OutboxStatus): string {
  switch (status) {
    case "DELIVERED":
      return "bg-emerald-100 text-emerald-800 border-emerald-200";
    case "PENDING":
      return "bg-sky-100 text-sky-800 border-sky-200";
    case "PROCESSING":
      return "bg-indigo-100 text-indigo-800 border-indigo-200";
    case "RETRY_SCHEDULED":
      return "bg-amber-100 text-amber-800 border-amber-200";
    case "DEAD_LETTER":
      return "bg-rose-100 text-rose-800 border-rose-200";
    case "CANCELLED":
      return "bg-slate-100 text-slate-700 border-slate-200";
  }
}

export function CloudEventsOutboxPanel({
  teamId,
}: CloudEventsOutboxPanelProps) {
  const [items, setItems] = useState<CloudEventsOutboxDTO[]>([]);
  const [total, setTotal] = useState(0);
  const [statusFilter, setStatusFilter] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [source, setSource] = useState("/docusend/workflow-bridge");
  const [subject, setSubject] = useState("envelope/default");
  const [eventType, setEventType] = useState<string>(
    CLOUDEVENTS_OUTBOX_EVENT_TYPE,
  );
  const [maxAttempts, setMaxAttempts] = useState(3);
  const [payloadText, setPayloadText] = useState('{"workflow":"signet-r35"}');

  const fetchOutbox = useCallback(async () => {
    if (!teamId) return;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ teamId, limit: "50", offset: "0" });
      if (statusFilter) {
        params.set("status", statusFilter);
      }
      const res = await fetch(`${API_BASE}?${params.toString()}`, {
        method: "GET",
        headers: { accept: "application/json" },
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(
          data?.message ?? `Failed to load outbox (${res.status})`,
        );
      }
      setItems(Array.isArray(data.items) ? data.items : []);
      setTotal(typeof data.total === "number" ? data.total : 0);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load outbox.");
    } finally {
      setLoading(false);
    }
  }, [teamId, statusFilter]);

  useEffect(() => {
    void fetchOutbox();
  }, [fetchOutbox]);

  async function handleEnqueue(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    setNotice(null);

    try {
      let parsedPayload: Record<string, unknown>;
      try {
        const candidate = JSON.parse(payloadText);
        if (
          candidate === null ||
          typeof candidate !== "object" ||
          Array.isArray(candidate)
        ) {
          throw new Error("Payload must be a JSON object.");
        }
        parsedPayload = candidate as Record<string, unknown>;
      } catch (parseErr) {
        throw new Error(
          parseErr instanceof Error
            ? parseErr.message
            : "Payload must be valid JSON.",
        );
      }

      const key =
        idempotencyKey.trim() ||
        `evt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

      const res = await fetch(API_BASE, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          teamId,
          idempotencyKey: key,
          eventType: eventType.trim() || CLOUDEVENTS_OUTBOX_EVENT_TYPE,
          source: source.trim(),
          subject: subject.trim(),
          maxAttempts: Number(maxAttempts) || 3,
          payload: parsedPayload,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(
          data?.message ?? `Failed to enqueue event (${res.status})`,
        );
      }
      setIdempotencyKey("");
      setNotice(
        data.replayed
          ? `Replayed existing idempotent event (${data.record?.id}).`
          : `Enqueued CloudEvent outbox record (${data.record?.id}).`,
      );
      await fetchOutbox();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to enqueue event.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleTransition(
    record: CloudEventsOutboxDTO,
    action: OutboxTransitionAction,
  ) {
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(API_BASE, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          teamId,
          id: record.id,
          expectedVersion: record.version,
          action,
          ...(action === "retry" || action === "dead_letter"
            ? { failureReason: `Operator triggered ${action}` }
            : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(
          data?.message ?? `Transition "${action}" failed (${res.status})`,
        );
      }
      setNotice(
        `Applied "${action}" to ${record.id} (status: ${data.record?.status}).`,
      );
      await fetchOutbox();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : `Failed to run "${action}".`,
      );
    }
  }

  async function handleDelete(record: CloudEventsOutboxDTO) {
    setError(null);
    setNotice(null);
    try {
      const params = new URLSearchParams({
        teamId,
        id: record.id,
        expectedVersion: String(record.version),
      });
      const res = await fetch(`${API_BASE}?${params.toString()}`, {
        method: "DELETE",
        headers: { accept: "application/json" },
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.message ?? `Delete failed (${res.status})`);
      }
      setNotice(`Deleted outbox record ${record.id}.`);
      await fetchOutbox();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to delete outbox record.",
      );
    }
  }

  return (
    <section className="space-y-6 rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            CloudEvents &amp; Durable Workflow Bridge
          </h2>
          <p className="text-sm text-slate-500">
            Transactional outbox for team{" "}
            <span className="font-mono text-slate-700">{teamId}</span> ({total}{" "}
            records)
          </p>
        </div>

        <div className="flex items-center gap-2">
          <select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700"
          >
            <option value="">All statuses</option>
            {OUTBOX_STATUSES.map((status) => (
              <option key={status} value={status}>
                {status}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void fetchOutbox()}
            disabled={loading}
            className="rounded-md border border-slate-300 bg-slate-50 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
          >
            {loading ? "Refreshing..." : "Refresh"}
          </button>
        </div>
      </header>

      {error && (
        <div
          role="alert"
          className="rounded-md border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-800"
        >
          {error}
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800"
        >
          {notice}
        </div>
      )}

      <form
        onSubmit={(e) => void handleEnqueue(e)}
        className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 md:grid-cols-2"
      >
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-700">
            Idempotency Key
          </label>
          <input
            type="text"
            value={idempotencyKey}
            onChange={(e) => setIdempotencyKey(e.target.value)}
            placeholder="Auto-generated if empty"
            className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm"
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-700">
            Event Type
          </label>
          <input
            type="text"
            value={eventType}
            onChange={(e) => setEventType(e.target.value)}
            className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs"
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-700">
            Source
          </label>
          <input
            type="text"
            required
            value={source}
            onChange={(e) => setSource(e.target.value)}
            className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm"
          />
        </div>
        <div className="grid grid-cols-3 gap-2">
          <div className="col-span-2">
            <label className="mb-1 block text-xs font-medium text-slate-700">
              Subject
            </label>
            <input
              type="text"
              required
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              Max Attempts
            </label>
            <input
              type="number"
              min={1}
              max={20}
              value={maxAttempts}
              onChange={(e) => setMaxAttempts(Number(e.target.value))}
              className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm"
            />
          </div>
        </div>
        <div className="md:col-span-2">
          <label className="mb-1 block text-xs font-medium text-slate-700">
            Payload JSON
          </label>
          <textarea
            rows={2}
            value={payloadText}
            onChange={(e) => setPayloadText(e.target.value)}
            className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs"
          />
        </div>
        <div className="flex justify-end md:col-span-2">
          <button
            type="submit"
            disabled={submitting}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? "Enqueueing..." : "Enqueue CloudEvent"}
          </button>
        </div>
      </form>

      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase text-slate-500">
            <tr>
              <th className="px-3 py-2">Subject / Key</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Attempts</th>
              <th className="px-3 py-2">Version</th>
              <th className="px-3 py-2">Audit Checksum</th>
              <th className="px-3 py-2 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {items.length === 0 ? (
              <tr>
                <td
                  colSpan={6}
                  className="px-3 py-6 text-center text-sm text-slate-500"
                >
                  {loading
                    ? "Loading outbox events..."
                    : "No CloudEvents outbox records found."}
                </td>
              </tr>
            ) : (
              items.map((record) => (
                <tr key={record.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2.5">
                    <div className="font-medium text-slate-900">
                      {record.subject}
                    </div>
                    <div className="font-mono text-xs text-slate-500">
                      {record.idempotencyKey}
                    </div>
                  </td>
                  <td className="px-3 py-2.5">
                    <span
                      className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${statusBadgeClasses(record.status)}`}
                    >
                      {record.status}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 font-mono text-xs text-slate-700">
                    {record.attemptCount} / {record.maxAttempts}
                  </td>
                  <td className="px-3 py-2.5 font-mono text-xs text-slate-700">
                    v{record.version}
                  </td>
                  <td className="px-3 py-2.5 font-mono text-xs text-slate-500">
                    {record.auditChecksum.slice(0, 14)}...
                  </td>
                  <td className="px-3 py-2.5 text-right">
                    <div className="inline-flex flex-wrap justify-end gap-1.5">
                      {(record.status === "PENDING" ||
                        record.status === "PROCESSING" ||
                        record.status === "RETRY_SCHEDULED") && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              void handleTransition(record, "deliver")
                            }
                            className="rounded border border-emerald-300 bg-emerald-50 px-2 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-100"
                          >
                            Deliver
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void handleTransition(record, "retry")
                            }
                            className="rounded border border-amber-300 bg-amber-50 px-2 py-1 text-xs font-medium text-amber-700 hover:bg-amber-100"
                          >
                            Retry
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void handleTransition(record, "dead_letter")
                            }
                            className="rounded border border-rose-300 bg-rose-50 px-2 py-1 text-xs font-medium text-rose-700 hover:bg-rose-100"
                          >
                            DLQ
                          </button>
                        </>
                      )}
                      {(record.status === "DEAD_LETTER" ||
                        record.status === "CANCELLED" ||
                        record.status === "RETRY_SCHEDULED") && (
                        <button
                          type="button"
                          onClick={() =>
                            void handleTransition(record, "requeue")
                          }
                          className="rounded border border-sky-300 bg-sky-50 px-2 py-1 text-xs font-medium text-sky-700 hover:bg-sky-100"
                        >
                          Requeue
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleDelete(record)}
                        className="rounded border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100"
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export default CloudEventsOutboxPanel;
