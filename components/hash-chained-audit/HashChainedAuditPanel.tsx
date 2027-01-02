"use client";

import { useCallback, useEffect, useState } from "react";

type AuditStatus = "ANCHORED" | "EXPORTED" | "VERIFIED" | "DEGRADED";

interface AuditEntryItem {
  id: string;
  teamId: string;
  idempotencyKey: string;
  dataroomId: string;
  previousHash: string;
  entryHash: string;
  merkleRoot: string;
  status: AuditStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

interface ChainVerification {
  valid: boolean;
  checkedCount: number;
  verifiedCount: number;
  verifiabilityPercent: number;
  computedMerkleRoot: string;
  brokenAtIndex: number | null;
  brokenEntryId: string | null;
  reason: string | null;
}

interface ListPayload {
  featureId: string;
  entries: AuditEntryItem[];
  verification: ChainVerification;
  degraded: boolean;
}

const API_ENDPOINT = "/api/v2/docusend_papermaker/hash-chained-audit";
const STATUS_OPTIONS: AuditStatus[] = [
  "ANCHORED",
  "EXPORTED",
  "VERIFIED",
  "DEGRADED",
];

function truncateHash(hash: string): string {
  if (!hash || hash.length <= 16) return hash;
  return `${hash.slice(0, 8)}...${hash.slice(-8)}`;
}

export function HashChainedAuditPanel({ teamId }: { teamId: string }) {
  const [entries, setEntries] = useState<AuditEntryItem[]>([]);
  const [verification, setVerification] = useState<ChainVerification | null>(
    null,
  );
  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [degraded, setDegraded] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const [dataroomId, setDataroomId] = useState<string>("");
  const [idempotencyKey, setIdempotencyKey] = useState<string>("");
  const [payloadText, setPayloadText] = useState<string>(
    '{"action":"DOCUMENT_VIEWED","actor":"system"}',
  );

  const loadEntries = useCallback(async () => {
    if (!teamId) return;
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(
        `${API_ENDPOINT}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        },
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          message?: string;
        } | null;
        throw new Error(
          body?.message ?? `Failed to load audit entries (${response.status})`,
        );
      }
      const data = (await response.json()) as ListPayload;
      setEntries(data.entries ?? []);
      setVerification(data.verification ?? null);
      setDegraded(Boolean(data.degraded));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load audit trail.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadEntries();
  }, [loadEntries]);

  async function handleCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    setSuccessMessage(null);
    try {
      let parsedPayload: Record<string, unknown>;
      try {
        const raw = JSON.parse(payloadText) as unknown;
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          throw new Error("Payload must be a JSON object.");
        }
        parsedPayload = raw as Record<string, unknown>;
      } catch {
        throw new Error("Payload JSON must be a valid non-empty JSON object.");
      }

      const key =
        idempotencyKey.trim() ||
        `audit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

      const response = await fetch(API_ENDPOINT, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          dataroomId: dataroomId.trim(),
          idempotencyKey: key,
          payloadJson: parsedPayload,
        }),
      });

      const body = (await response.json().catch(() => null)) as {
        message?: string;
        idempotentReplay?: boolean;
      } | null;

      if (!response.ok) {
        throw new Error(
          body?.message ?? `Failed to create audit entry (${response.status})`,
        );
      }

      setSuccessMessage(
        body?.idempotentReplay
          ? "Idempotent replay returned existing anchored entry."
          : "Audit entry anchored to SHA-256 hash chain.",
      );
      setIdempotencyKey("");
      await loadEntries();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to create audit entry.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleUpdateStatus(
    entry: AuditEntryItem,
    nextStatus: AuditStatus,
  ) {
    setError(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(API_ENDPOINT, {
        method: "PATCH",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: entry.id,
          teamId,
          version: entry.version,
          status: nextStatus,
        }),
      });
      const body = (await response.json().catch(() => null)) as {
        message?: string;
      } | null;
      if (!response.ok) {
        throw new Error(
          body?.message ?? `Failed to update status (${response.status})`,
        );
      }
      setSuccessMessage(`Entry ${entry.id} updated to ${nextStatus}.`);
      await loadEntries();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to update entry status.",
      );
    }
  }

  async function handleDelete(entry: AuditEntryItem) {
    setError(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(API_ENDPOINT, {
        method: "DELETE",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: entry.id,
          teamId,
        }),
      });
      const body = (await response.json().catch(() => null)) as {
        message?: string;
      } | null;
      if (!response.ok) {
        throw new Error(
          body?.message ?? `Failed to delete entry (${response.status})`,
        );
      }
      setSuccessMessage(`Entry ${entry.id} deleted.`);
      await loadEntries();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete entry.");
    }
  }

  return (
    <section className="space-y-4 rounded-lg border border-neutral-200 bg-white p-4 shadow-sm">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-neutral-900">
            Immutable Hash-Chained Audit Trail (R35-F58)
          </h2>
          <p className="text-xs text-neutral-500">
            SHA-256 hash chain with Merkle root anchoring and court export
            integrity verification.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadEntries()}
          className="rounded border border-neutral-300 px-3 py-1 text-xs font-medium text-neutral-700 hover:bg-neutral-50"
        >
          Refresh
        </button>
      </header>

      {degraded && (
        <div
          role="status"
          className="rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
        >
          Degraded mode: circuit breaker is temporarily open. Showing safe
          fallback state.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800"
        >
          {error}
        </div>
      )}

      {successMessage && (
        <div
          role="status"
          className="rounded border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-800"
        >
          {successMessage}
        </div>
      )}

      {verification && !loading && (
        <div className="rounded border border-neutral-200 bg-neutral-50 p-3 text-xs text-neutral-700">
          <span className="font-semibold">Chain Status:</span>{" "}
          {verification.valid ? "VERIFIED" : "TAMPER DETECTED"} |{" "}
          <span className="font-semibold">Verifiability:</span>{" "}
          {verification.verifiabilityPercent}% ({verification.verifiedCount}/
          {verification.checkedCount}) |{" "}
          <span className="font-semibold">Merkle Root:</span>{" "}
          <code>{truncateHash(verification.computedMerkleRoot)}</code>
          {verification.reason ? ` | Reason: ${verification.reason}` : ""}
        </div>
      )}

      <form
        onSubmit={(e) => void handleCreate(e)}
        className="grid gap-3 rounded border border-neutral-200 p-3 md:grid-cols-4"
      >
        <input
          type="text"
          required
          value={dataroomId}
          onChange={(e) => setDataroomId(e.target.value)}
          placeholder="Dataroom ID"
          className="rounded border border-neutral-300 px-2 py-1.5 text-sm"
        />
        <input
          type="text"
          value={idempotencyKey}
          onChange={(e) => setIdempotencyKey(e.target.value)}
          placeholder="Idempotency key (optional)"
          className="rounded border border-neutral-300 px-2 py-1.5 text-sm"
        />
        <input
          type="text"
          required
          value={payloadText}
          onChange={(e) => setPayloadText(e.target.value)}
          placeholder='{"action":"SIGNED"}'
          className="rounded border border-neutral-300 px-2 py-1.5 font-mono text-xs"
        />
        <button
          type="submit"
          disabled={submitting || !dataroomId.trim()}
          className="rounded bg-neutral-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
        >
          {submitting ? "Anchoring..." : "Anchor Entry"}
        </button>
      </form>

      {loading ? (
        <div className="p-4 text-sm text-neutral-500">
          Loading audit trail entries...
        </div>
      ) : entries.length === 0 ? (
        <div className="rounded border border-dashed border-neutral-300 p-6 text-center text-sm text-neutral-500">
          No hash-chained audit entries found for this team.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-neutral-200 text-left text-xs">
            <thead className="bg-neutral-50 text-neutral-600">
              <tr>
                <th className="px-3 py-2 font-medium">Dataroom</th>
                <th className="px-3 py-2 font-medium">Entry Hash</th>
                <th className="px-3 py-2 font-medium">Previous Hash</th>
                <th className="px-3 py-2 font-medium">Merkle Root</th>
                <th className="px-3 py-2 font-medium">Version</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200 bg-white">
              {entries.map((entry) => (
                <tr key={entry.id}>
                  <td className="px-3 py-2 font-medium text-neutral-900">
                    {entry.dataroomId}
                  </td>
                  <td className="px-3 py-2 font-mono text-neutral-600">
                    {truncateHash(entry.entryHash)}
                  </td>
                  <td className="px-3 py-2 font-mono text-neutral-600">
                    {truncateHash(entry.previousHash)}
                  </td>
                  <td className="px-3 py-2 font-mono text-neutral-600">
                    {truncateHash(entry.merkleRoot)}
                  </td>
                  <td className="px-3 py-2 text-neutral-700">
                    v{entry.version}
                  </td>
                  <td className="px-3 py-2">
                    <select
                      aria-label={`Status for ${entry.id}`}
                      value={entry.status}
                      onChange={(e) =>
                        void handleUpdateStatus(
                          entry,
                          e.target.value as AuditStatus,
                        )
                      }
                      className="rounded border border-neutral-300 px-1.5 py-1 text-xs"
                    >
                      {STATUS_OPTIONS.map((statusOption) => (
                        <option key={statusOption} value={statusOption}>
                          {statusOption}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-3 py-2">
                    <button
                      type="button"
                      onClick={() => void handleDelete(entry)}
                      className="rounded border border-red-300 px-2 py-1 text-xs text-red-700 hover:bg-red-50"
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
