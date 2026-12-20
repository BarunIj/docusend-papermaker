"use client";

import React, { useCallback, useEffect, useState } from "react";

interface HealthNote {
  code: string;
  rule: "R38";
  severity: "INFO" | "WARNING" | "CRITICAL";
  message: string;
  recordedAt: string;
}

interface SyncRecordItem {
  id: string;
  provider: string;
  dealId: string;
  contactEmailMasked: string;
  dealStage: string;
  syncDirection: string;
  status: string;
  version: number;
  healthNotesJson: HealthNote[];
  updatedAt: string;
}

interface ListResponse {
  teamId: string;
  degraded: boolean;
  count: number;
  records: SyncRecordItem[];
  error?: string;
}

const API_BASE = "/api/v2/docusend_papermaker/crm-deal-sync";

export function CrmDealSyncPanel({ teamId }: { teamId: string }) {
  const [records, setRecords] = useState<SyncRecordItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [degraded, setDegraded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [dealId, setDealId] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [dealStage, setDealStage] = useState("QUALIFIED");
  const [provider, setProvider] = useState("TWENTY_CRM");

  const loadRecords = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          cache: "no-store",
        },
      );
      const data = (await response.json()) as ListResponse;
      if (!response.ok) {
        setError(
          data.error ?? `Failed to load sync records (${response.status})`,
        );
        setRecords([]);
        return;
      }
      setRecords(Array.isArray(data.records) ? data.records : []);
      setDegraded(Boolean(data.degraded));
    } catch {
      setError("Network error while loading CRM deal sync records.");
      setRecords([]);
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadRecords();
  }, [loadRecords]);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(API_BASE, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": `ui-${dealId.trim()}-${Date.now()}`,
        },
        body: JSON.stringify({
          teamId,
          provider,
          dealId: dealId.trim(),
          contactEmail: contactEmail.trim(),
          dealStage: dealStage.trim(),
          syncDirection: "BIDIRECTIONAL",
        }),
      });
      const payload = (await response.json()) as {
        error?: string;
        deduplicated?: boolean;
        degraded?: boolean;
        record?: SyncRecordItem;
      };
      if (!response.ok) {
        setError(payload.error ?? `Sync failed (${response.status})`);
        return;
      }
      setDegraded(Boolean(payload.degraded));
      setNotice(
        payload.deduplicated
          ? "Contact deduplicated by canonical email hash and updated in place."
          : "CRM deal-stage & contact sync created.",
      );
      setDealId("");
      setContactEmail("");
      await loadRecords();
    } catch {
      setError("Network error while submitting CRM deal sync.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDelete(recordId: string) {
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(recordId)}`,
        {
          method: "DELETE",
        },
      );
      if (!response.ok) {
        const data = (await response.json()) as { error?: string };
        setError(data.error ?? `Delete failed (${response.status})`);
        return;
      }
      setNotice("Sync record deleted.");
      await loadRecords();
    } catch {
      setError("Network error while deleting sync record.");
    }
  }

  return (
    <section
      aria-label="CRM Deal-Stage and Contact Sync"
      className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm"
    >
      <header className="mb-4 flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Bidirectional CRM Deal-Stage &amp; Contact Sync
          </h2>
          <p className="text-sm text-slate-600">
            Canonical email deduplication, R38 deal-health notes, and PII-safe
            field mapping.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadRecords()}
          disabled={loading}
          className="rounded border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          {loading ? "Refreshing..." : "Refresh"}
        </button>
      </header>

      {degraded && (
        <div
          role="status"
          className="mb-4 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
        >
          Degraded mode active: upstream CRM failures triggered tenant circuit
          breaker protection.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mb-4 rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800"
        >
          {error}
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="mb-4 rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-900"
        >
          {notice}
        </div>
      )}

      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5"
      >
        <input
          type="text"
          required
          value={dealId}
          onChange={(e) => setDealId(e.target.value)}
          placeholder="Deal ID"
          className="rounded border border-slate-300 px-3 py-2 text-sm"
        />
        <input
          type="email"
          required
          value={contactEmail}
          onChange={(e) => setContactEmail(e.target.value)}
          placeholder="contact@company.com"
          className="rounded border border-slate-300 px-3 py-2 text-sm"
        />
        <input
          type="text"
          required
          value={dealStage}
          onChange={(e) => setDealStage(e.target.value)}
          placeholder="Deal stage"
          className="rounded border border-slate-300 px-3 py-2 text-sm"
        />
        <select
          value={provider}
          onChange={(e) => setProvider(e.target.value)}
          className="rounded border border-slate-300 px-3 py-2 text-sm"
        >
          <option value="TWENTY_CRM">Twenty CRM</option>
          <option value="HUBSPOT">HubSpot</option>
          <option value="SALESFORCE">Salesforce</option>
          <option value="PIPEDRIVE">Pipedrive</option>
        </select>
        <button
          type="submit"
          disabled={submitting}
          className="rounded bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {submitting ? "Syncing..." : "Sync Deal"}
        </button>
      </form>

      {loading ? (
        <p className="text-sm text-slate-500">Loading CRM sync records...</p>
      ) : records.length === 0 ? (
        <p className="text-sm text-slate-500">
          No CRM deal sync records found for this team yet.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead>
              <tr className="text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                <th className="px-3 py-2">Deal</th>
                <th className="px-3 py-2">Contact</th>
                <th className="px-3 py-2">Provider</th>
                <th className="px-3 py-2">Stage</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Version</th>
                <th className="px-3 py-2">R38 Health</th>
                <th className="px-3 py-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {records.map((record) => (
                <tr key={record.id}>
                  <td className="px-3 py-2 font-medium text-slate-900">
                    {record.dealId}
                  </td>
                  <td className="px-3 py-2 text-slate-700">
                    {record.contactEmailMasked}
                  </td>
                  <td className="px-3 py-2 text-slate-600">
                    {record.provider}
                  </td>
                  <td className="px-3 py-2 text-slate-700">
                    {record.dealStage}
                  </td>
                  <td className="px-3 py-2 text-slate-700">{record.status}</td>
                  <td className="px-3 py-2 text-slate-600">
                    v{record.version}
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-600">
                    {record.healthNotesJson[0]?.code ?? "—"}
                  </td>
                  <td className="px-3 py-2">
                    <button
                      type="button"
                      onClick={() => void handleDelete(record.id)}
                      className="text-xs font-medium text-red-700 hover:underline"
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
