"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";

type PolicyStatus = "ACTIVE" | "PAUSED" | "REVOKED" | "DEGRADED";

interface PolicyItem {
  id: string;
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  maskedTabs: string[];
  maskedColumns: string[];
  stripFormulas: boolean;
  allowRawDownload: boolean;
  status: PolicyStatus;
  version: number;
  auditChecksum: string;
  createdAt: string;
  updatedAt: string;
}

interface ApiErrorPayload {
  error?: {
    code?: string;
    message?: string;
  };
}

const API_BASE = "/api/v2/docusend_papermaker/excel-cell-masking";

function parseCommaList(input: string): string[] {
  return input
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

export function ExcelCellMaskingPanel({ teamId }: { teamId: string }) {
  const [policies, setPolicies] = useState<PolicyItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [degraded, setDegraded] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const [documentId, setDocumentId] = useState("");
  const [maskedTabsInput, setMaskedTabsInput] = useState("");
  const [maskedColumnsInput, setMaskedColumnsInput] = useState("");

  const loadPolicies = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    setDegraded(false);

    try {
      const url = `${API_BASE}?teamId=${encodeURIComponent(teamId)}`;
      const response = await fetch(url, {
        method: "GET",
        credentials: "include",
        cache: "no-store",
      });

      if (response.status === 503) {
        setDegraded(true);
        const body = (await response
          .json()
          .catch(() => ({}))) as ApiErrorPayload;
        setErrorMessage(
          body.error?.message ??
            "Masking viewer service is temporarily degraded.",
        );
        return;
      }

      if (!response.ok) {
        const body = (await response
          .json()
          .catch(() => ({}))) as ApiErrorPayload;
        setErrorMessage(
          body.error?.message ??
            `Failed to load masking policies (${response.status}).`,
        );
        return;
      }

      const data = (await response.json()) as { items?: PolicyItem[] };
      const items = data.items ?? [];
      setPolicies(items);
      if (items.some((item) => item.status === "DEGRADED")) {
        setDegraded(true);
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Network error while loading policies.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadPolicies();
  }, [loadPolicies]);

  const handleCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitting(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const trimmedDocId = documentId.trim();
      if (!trimmedDocId) {
        setErrorMessage("Document ID is required.");
        return;
      }

      const idempotencyKey = `f51-${trimmedDocId}-${Date.now()}`;
      const response = await fetch(API_BASE, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          idempotencyKey,
          documentId: trimmedDocId,
          maskedTabs: parseCommaList(maskedTabsInput),
          maskedColumns: parseCommaList(maskedColumnsInput),
          stripFormulas: true,
          allowRawDownload: false,
        }),
      });

      if (response.status === 503) {
        setDegraded(true);
      }

      if (!response.ok) {
        const body = (await response
          .json()
          .catch(() => ({}))) as ApiErrorPayload;
        setErrorMessage(
          body.error?.message ??
            `Failed to create masking policy (${response.status}).`,
        );
        return;
      }

      setDocumentId("");
      setMaskedTabsInput("");
      setMaskedColumnsInput("");
      setSuccessMessage("Cell-level masking policy created.");
      await loadPolicies();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to create policy.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleStatusUpdate = async (
    policy: PolicyItem,
    nextStatus: PolicyStatus,
  ) => {
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const response = await fetch(API_BASE, {
        method: "PATCH",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: policy.id,
          teamId,
          expectedVersion: policy.version,
          status: nextStatus,
        }),
      });

      if (response.status === 503) {
        setDegraded(true);
      }

      if (!response.ok) {
        const body = (await response
          .json()
          .catch(() => ({}))) as ApiErrorPayload;
        setErrorMessage(
          body.error?.message ??
            `Failed to update policy status (${response.status}).`,
        );
        return;
      }

      setSuccessMessage(
        `Policy ${policy.documentId} updated to ${nextStatus}.`,
      );
      await loadPolicies();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to update policy.",
      );
    }
  };

  const handleDelete = async (policy: PolicyItem) => {
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const url = `${API_BASE}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(policy.id)}`;
      const response = await fetch(url, {
        method: "DELETE",
        credentials: "include",
      });

      if (response.status === 503) {
        setDegraded(true);
      }

      if (!response.ok) {
        const body = (await response
          .json()
          .catch(() => ({}))) as ApiErrorPayload;
        setErrorMessage(
          body.error?.message ??
            `Failed to delete policy (${response.status}).`,
        );
        return;
      }

      setSuccessMessage(`Policy ${policy.documentId} deleted.`);
      await loadPolicies();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to delete policy.",
      );
    }
  };

  return (
    <section
      aria-label="Cell-Level Excel/CSV Formula & Tab Masking Viewer"
      className="space-y-4 rounded-lg border border-neutral-200 bg-white p-4 text-sm text-neutral-900"
    >
      <header className="flex items-center justify-between border-b border-neutral-200 pb-3">
        <div>
          <h2 className="text-base font-semibold">
            Excel/CSV Formula &amp; Tab Masking (R35-F51)
          </h2>
          <p className="text-xs text-neutral-600">
            Formulas are always stripped to display values and raw downloads are
            disabled.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadPolicies()}
          disabled={loading}
          className="rounded border border-neutral-300 px-3 py-1 text-xs font-medium hover:bg-neutral-50 disabled:opacity-50"
        >
          Refresh
        </button>
      </header>

      {degraded && (
        <div
          role="status"
          className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900"
        >
          Degraded state detected: one or more policies or upstream checks are
          currently degraded.
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="rounded border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-900"
        >
          {errorMessage}
        </div>
      )}

      {successMessage && (
        <div
          role="status"
          className="rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-900"
        >
          {successMessage}
        </div>
      )}

      <form
        onSubmit={(e) => void handleCreate(e)}
        className="grid gap-3 rounded border border-neutral-200 bg-neutral-50 p-3 md:grid-cols-4"
      >
        <label className="flex flex-col gap-1 text-xs">
          <span className="font-medium">Document ID</span>
          <input
            type="text"
            value={documentId}
            onChange={(e) => setDocumentId(e.target.value)}
            placeholder="doc_financials_q4"
            className="rounded border border-neutral-300 bg-white px-2 py-1"
            required
          />
        </label>
        <label className="flex flex-col gap-1 text-xs">
          <span className="font-medium">Masked Tabs (comma-separated)</span>
          <input
            type="text"
            value={maskedTabsInput}
            onChange={(e) => setMaskedTabsInput(e.target.value)}
            placeholder="Payroll, InternalModel"
            className="rounded border border-neutral-300 bg-white px-2 py-1"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs">
          <span className="font-medium">Masked Columns (comma-separated)</span>
          <input
            type="text"
            value={maskedColumnsInput}
            onChange={(e) => setMaskedColumnsInput(e.target.value)}
            placeholder="SSN, MarginFormula"
            className="rounded border border-neutral-300 bg-white px-2 py-1"
          />
        </label>
        <div className="flex items-end">
          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-neutral-800 disabled:opacity-50"
          >
            {submitting ? "Creating..." : "Create Policy"}
          </button>
        </div>
      </form>

      {loading ? (
        <div className="py-6 text-center text-xs text-neutral-500">
          Loading masking policies...
        </div>
      ) : policies.length === 0 ? (
        <div className="rounded border border-dashed border-neutral-300 py-6 text-center text-xs text-neutral-500">
          No cell-level masking policies configured for this team yet.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-neutral-200 text-neutral-600">
                <th className="py-2 pr-3 font-medium">Document</th>
                <th className="py-2 pr-3 font-medium">Masked Tabs</th>
                <th className="py-2 pr-3 font-medium">Masked Columns</th>
                <th className="py-2 pr-3 font-medium">Status</th>
                <th className="py-2 pr-3 font-medium">Version</th>
                <th className="py-2 pr-3 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {policies.map((policy) => (
                <tr key={policy.id} className="border-b border-neutral-100">
                  <td className="py-2 pr-3 font-mono">{policy.documentId}</td>
                  <td className="py-2 pr-3">
                    {policy.maskedTabs.length > 0
                      ? policy.maskedTabs.join(", ")
                      : "None"}
                  </td>
                  <td className="py-2 pr-3">
                    {policy.maskedColumns.length > 0
                      ? policy.maskedColumns.join(", ")
                      : "None"}
                  </td>
                  <td className="py-2 pr-3 font-medium">{policy.status}</td>
                  <td className="py-2 pr-3">v{policy.version}</td>
                  <td className="py-2 pr-3">
                    <div className="flex flex-wrap gap-1">
                      {(["ACTIVE", "PAUSED", "REVOKED"] as PolicyStatus[]).map(
                        (nextStatus) => (
                          <button
                            key={nextStatus}
                            type="button"
                            disabled={policy.status === nextStatus}
                            onClick={() =>
                              void handleStatusUpdate(policy, nextStatus)
                            }
                            className="rounded border border-neutral-300 px-2 py-0.5 hover:bg-neutral-50 disabled:opacity-40"
                          >
                            {nextStatus}
                          </button>
                        ),
                      )}
                      <button
                        type="button"
                        onClick={() => void handleDelete(policy)}
                        className="rounded border border-red-300 px-2 py-0.5 text-red-700 hover:bg-red-50"
                      >
                        Delete
                      </button>
                    </div>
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
