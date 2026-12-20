"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";

type GateStatus = "BLOCKED" | "APPROVED" | "ALLOWLISTED" | "DEGRADED";

interface PiiFindingItem {
  id: string;
  category: "SSN" | "EMAIL" | "PAYMENT_CARD" | "MNPI";
  ruleId: string;
  maskedMatch: string;
  allowlisted: boolean;
  reason?: string;
}

interface ScanItem {
  id: string;
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  findingsCount: number;
  findingsJson: PiiFindingItem[];
  status: GateStatus;
  version: number;
  auditChecksum: string;
  createdAt: string;
  updatedAt: string;
}

type PanelState = "loading" | "empty" | "error" | "degraded" | "success";

const API_BASE = "/api/v2/docusend_papermaker/pii-redaction-gate";

export function PiiRedactionGatePanel({ teamId }: { teamId: string }) {
  const [items, setItems] = useState<ScanItem[]>([]);
  const [panelState, setPanelState] = useState<PanelState>("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [documentId, setDocumentId] = useState("");
  const [content, setContent] = useState("");
  const [allowlistText, setAllowlistText] = useState("");

  const loadScans = useCallback(async () => {
    setPanelState("loading");
    setErrorMessage(null);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          credentials: "include",
          cache: "no-store",
        },
      );
      if (response.status === 503 || response.status === 429) {
        const payload = (await response.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        setPanelState("degraded");
        setErrorMessage(
          payload?.error?.message ??
            "Redaction gate is temporarily degraded. Please retry shortly.",
        );
        return;
      }
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        setPanelState("error");
        setErrorMessage(
          payload?.error?.message ??
            `Failed to load scans (${response.status}).`,
        );
        return;
      }

      const payload = (await response.json()) as { items?: ScanItem[] };
      const list = Array.isArray(payload.items) ? payload.items : [];
      setItems(list);
      const hasDegradedRecord = list.some((item) => item.status === "DEGRADED");
      if (list.length === 0) {
        setPanelState("empty");
      } else if (hasDegradedRecord) {
        setPanelState("degraded");
      } else {
        setPanelState("success");
      }
    } catch (err) {
      setPanelState("error");
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Network error while loading scans.",
      );
    }
  }, [teamId]);

  useEffect(() => {
    void loadScans();
  }, [loadScans]);

  async function handleCreateScan(event: FormEvent) {
    event.preventDefault();
    if (!documentId.trim() || !content.trim()) {
      setErrorMessage("Document ID and content are required.");
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const allowlist = allowlistText
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean);

      const idempotencyKey = `f54-${documentId.trim()}-${Date.now()}`;
      const response = await fetch(API_BASE, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          documentId: documentId.trim(),
          idempotencyKey,
          content,
          allowlist,
        }),
      });

      const payload = (await response.json().catch(() => null)) as {
        item?: ScanItem;
        error?: { message?: string };
      } | null;

      if (!response.ok) {
        setPanelState(
          response.status === 503 || response.status === 429
            ? "degraded"
            : "error",
        );
        setErrorMessage(
          payload?.error?.message ?? `Scan failed (${response.status}).`,
        );
        return;
      }

      setDocumentId("");
      setContent("");
      setAllowlistText("");
      setStatusMessage(
        payload?.item
          ? `Scan completed: ${payload.item.status} (${payload.item.findingsCount} finding(s)).`
          : "Scan completed.",
      );
      await loadScans();
    } catch (err) {
      setPanelState("error");
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Network error while running scan.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleUpdateStatus(item: ScanItem, nextStatus: GateStatus) {
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const response = await fetch(API_BASE, {
        method: "PATCH",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          id: item.id,
          expectedVersion: item.version,
          status: nextStatus,
          reason: `Updated from UI panel to ${nextStatus}`,
        }),
      });

      const payload = (await response.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;

      if (!response.ok) {
        setErrorMessage(
          payload?.error?.message ??
            `Status update failed (${response.status}).`,
        );
        return;
      }

      setStatusMessage(`Updated ${item.documentId} to ${nextStatus}.`);
      await loadScans();
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Network error while updating status.",
      );
    }
  }

  async function handleDelete(item: ScanItem) {
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(item.id)}`,
        {
          method: "DELETE",
          credentials: "include",
        },
      );

      const payload = (await response.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;

      if (!response.ok) {
        setErrorMessage(
          payload?.error?.message ?? `Delete failed (${response.status}).`,
        );
        return;
      }

      setStatusMessage(`Deleted scan for ${item.documentId}.`);
      await loadScans();
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Network error while deleting scan.",
      );
    }
  }

  return (
    <section
      aria-label="Automated PII/MNPI Pre-Publish Redaction Gate"
      className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm"
    >
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            PII / MNPI Pre-Publish Redaction Gate (R35-F54)
          </h2>
          <p className="text-sm text-slate-600">
            Team: <span className="font-mono">{teamId}</span>
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadScans()}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          Refresh
        </button>
      </div>

      <form onSubmit={handleCreateScan} className="mb-6 space-y-3">
        <div>
          <label
            htmlFor="f54-document-id"
            className="mb-1 block text-xs font-medium text-slate-700"
          >
            Document ID
          </label>
          <input
            id="f54-document-id"
            type="text"
            value={documentId}
            onChange={(e) => setDocumentId(e.target.value)}
            placeholder="doc-2026-001"
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
        <div>
          <label
            htmlFor="f54-content"
            className="mb-1 block text-xs font-medium text-slate-700"
          >
            Content to Scan
          </label>
          <textarea
            id="f54-content"
            rows={4}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="Paste draft text before publishing..."
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
        <div>
          <label
            htmlFor="f54-allowlist"
            className="mb-1 block text-xs font-medium text-slate-700"
          >
            Allowlist (comma-separated, optional)
          </label>
          <input
            id="f54-allowlist"
            type="text"
            value={allowlistText}
            onChange={(e) => setAllowlistText(e.target.value)}
            placeholder="public@company.com"
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
        <button
          type="submit"
          disabled={submitting}
          className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {submitting ? "Scanning..." : "Run Redaction Gate Scan"}
        </button>
      </form>

      {statusMessage ? (
        <div
          role="status"
          className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800"
        >
          {statusMessage}
        </div>
      ) : null}

      {errorMessage ? (
        <div
          role="alert"
          className="mb-4 rounded-md border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"
        >
          {errorMessage}
        </div>
      ) : null}

      {panelState === "loading" ? (
        <p className="text-sm text-slate-500">Loading scan history...</p>
      ) : null}

      {panelState === "degraded" ? (
        <p className="mb-3 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          Degraded mode active: one or more scans or gate dependencies require
          attention.
        </p>
      ) : null}

      {panelState === "empty" ? (
        <p className="text-sm text-slate-500">
          No PII/MNPI redaction gate scans recorded for this team yet.
        </p>
      ) : null}

      {items.length > 0 ? (
        <ul className="divide-y divide-slate-200">
          {items.map((item) => (
            <li key={item.id} className="py-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-mono text-sm font-medium text-slate-900">
                    {item.documentId}
                  </p>
                  <p className="text-xs text-slate-500">
                    Status: <span className="font-semibold">{item.status}</span>{" "}
                    · Findings: {item.findingsCount} · v{item.version}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void handleUpdateStatus(item, "APPROVED")}
                    className="rounded border border-emerald-300 px-2.5 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-50"
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleUpdateStatus(item, "ALLOWLISTED")}
                    className="rounded border border-blue-300 px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50"
                  >
                    Allowlist
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleUpdateStatus(item, "BLOCKED")}
                    className="rounded border border-amber-300 px-2.5 py-1 text-xs font-medium text-amber-700 hover:bg-amber-50"
                  >
                    Block
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete(item)}
                    className="rounded border border-rose-300 px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50"
                  >
                    Delete
                  </button>
                </div>
              </div>
              {item.findingsJson.length > 0 ? (
                <ul className="mt-2 space-y-1 text-xs text-slate-600">
                  {item.findingsJson.map((finding) => (
                    <li key={finding.id} className="font-mono">
                      [{finding.category}] {finding.maskedMatch}{" "}
                      {finding.allowlisted ? "(allowlisted)" : "(blocking)"}
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
