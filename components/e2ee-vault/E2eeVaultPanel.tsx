"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  E2EE_VAULT_STATUSES,
  KEY_WRAP_ALGORITHMS,
  type E2eeVaultStatus,
  type KeyWrapAlgorithm,
} from "@/lib/e2ee-vault/types";

interface VaultEntryItem {
  id: string;
  teamId: string;
  idempotencyKey: string;
  vaultId: string;
  keyWrapAlgo: string;
  ciphertextHash: string;
  rebacDecision: string;
  actorPrincipal: string;
  status: E2eeVaultStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

type PanelState = "loading" | "empty" | "error" | "degraded" | "success";

const API_ENDPOINT = "/api/v2/docusend_papermaker/e2ee-vault";

function createClientIdempotencyKey(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return `vault-${crypto.randomUUID()}`;
  }
  return `vault-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function computeSha256HexBrowser(input: string): Promise<string> {
  if (typeof crypto === "undefined" || !crypto.subtle) {
    throw new Error(
      "Web Crypto API is unavailable in this browser context. Enter a 64-char SHA-256 hex digest manually.",
    );
  }
  const encoded = new TextEncoder().encode(input);
  const digestBuffer = await crypto.subtle.digest("SHA-256", encoded);
  const bytes = Array.from(new Uint8Array(digestBuffer));
  return bytes.map((b) => b.toString(16).padStart(2, "0")).join("");
}

function statusBadgeClass(status: E2eeVaultStatus): string {
  switch (status) {
    case "SEALED":
      return "bg-indigo-100 text-indigo-800 border-indigo-200";
    case "ACTIVE":
      return "bg-emerald-100 text-emerald-800 border-emerald-200";
    case "REVOKED":
      return "bg-rose-100 text-rose-800 border-rose-200";
    case "DEGRADED":
      return "bg-amber-100 text-amber-900 border-amber-300";
    default:
      return "bg-slate-100 text-slate-800 border-slate-200";
  }
}

export function E2eeVaultPanel({ teamId }: { teamId: string }) {
  const [items, setItems] = useState<VaultEntryItem[]>([]);
  const [total, setTotal] = useState<number>(0);
  const [panelState, setPanelState] = useState<PanelState>("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [busyEntryId, setBusyEntryId] = useState<string | null>(null);

  const [vaultId, setVaultId] = useState<string>("vault-sensitive-01");
  const [keyWrapAlgo, setKeyWrapAlgo] =
    useState<KeyWrapAlgorithm>("AES-256-GCM");
  const [ciphertextHash, setCiphertextHash] = useState<string>("");
  const [rawCiphertextInput, setRawCiphertextInput] = useState<string>("");
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() =>
    createClientIdempotencyKey(),
  );

  const loadEntries = useCallback(async () => {
    setPanelState("loading");
    setErrorMessage(null);

    try {
      const params = new URLSearchParams({ teamId, limit: "50", offset: "0" });
      const response = await fetch(`${API_ENDPOINT}?${params.toString()}`, {
        method: "GET",
        credentials: "same-origin",
        headers: {
          Accept: "application/json",
        },
        cache: "no-store",
      });

      const payload = (await response.json().catch(() => ({}))) as {
        items?: VaultEntryItem[];
        total?: number;
        error?: { code?: string; message?: string };
      };

      if (response.status === 503) {
        setErrorMessage(
          payload.error?.message ??
            "Vault ledger is currently in degraded mode (circuit breaker open).",
        );
        setPanelState("degraded");
        return;
      }

      if (!response.ok) {
        setErrorMessage(
          payload.error?.message ??
            `Failed to load vault entries (HTTP ${response.status}).`,
        );
        setPanelState("error");
        return;
      }

      const nextItems = Array.isArray(payload.items) ? payload.items : [];
      setItems(nextItems);
      setTotal(
        typeof payload.total === "number" ? payload.total : nextItems.length,
      );

      if (nextItems.length === 0) {
        setPanelState("empty");
      } else if (nextItems.some((item) => item.status === "DEGRADED")) {
        setPanelState("degraded");
      } else {
        setPanelState("success");
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Network error while loading zero-knowledge vault ledger.",
      );
      setPanelState("error");
    }
  }, [teamId]);

  useEffect(() => {
    void loadEntries();
  }, [loadEntries]);

  async function handleDeriveHashFromCiphertext() {
    setErrorMessage(null);
    if (!rawCiphertextInput.trim()) {
      setErrorMessage(
        "Enter client-encrypted ciphertext before computing SHA-256.",
      );
      return;
    }
    try {
      const digest = await computeSha256HexBrowser(rawCiphertextInput.trim());
      setCiphertextHash(digest);
      setStatusMessage(
        "Computed SHA-256 ciphertext digest locally in browser.",
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Unable to compute SHA-256 digest.",
      );
    }
  }

  async function handleCreateEntry(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setErrorMessage(null);
    setStatusMessage(null);

    try {
      const response = await fetch(API_ENDPOINT, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        cache: "no-store",
        body: JSON.stringify({
          teamId,
          idempotencyKey: idempotencyKey.trim(),
          vaultId: vaultId.trim(),
          keyWrapAlgo,
          ciphertextHash: ciphertextHash.trim(),
          status: "SEALED",
          payloadJson: {
            zeroKnowledgeMode: true,
            clientSealedAt: new Date().toISOString(),
          },
        }),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        data?: VaultEntryItem;
        idempotentReplay?: boolean;
        error?: { code?: string; message?: string };
      };

      if (response.status === 503) {
        setErrorMessage(
          payload.error?.message ??
            "Vault service is temporarily degraded. Please retry shortly.",
        );
        setPanelState("degraded");
        return;
      }

      if (!response.ok) {
        setErrorMessage(
          payload.error?.message ??
            `Unable to seal vault entry (HTTP ${response.status}).`,
        );
        setPanelState("error");
        return;
      }

      setStatusMessage(
        payload.idempotentReplay
          ? "Idempotent replay: existing sealed vault entry returned."
          : "Sealed zero-knowledge vault entry recorded in security audit ledger.",
      );
      setIdempotencyKey(createClientIdempotencyKey());
      setRawCiphertextInput("");
      await loadEntries();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to create vault entry.",
      );
      setPanelState("error");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleStatusUpdate(
    item: VaultEntryItem,
    nextStatus: E2eeVaultStatus,
  ) {
    if (item.status === nextStatus) return;
    setBusyEntryId(item.id);
    setErrorMessage(null);
    setStatusMessage(null);

    try {
      const response = await fetch(API_ENDPOINT, {
        method: "PATCH",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        cache: "no-store",
        body: JSON.stringify({
          id: item.id,
          teamId,
          expectedVersion: item.version,
          status: nextStatus,
        }),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        data?: VaultEntryItem;
        error?: { code?: string; message?: string };
      };

      if (response.status === 503) {
        setErrorMessage(
          payload.error?.message ??
            "Vault service is degraded; status update could not be applied.",
        );
        setPanelState("degraded");
        return;
      }

      if (!response.ok) {
        setErrorMessage(
          payload.error?.message ??
            `Failed to update entry status (HTTP ${response.status}).`,
        );
        setPanelState("error");
        return;
      }

      setStatusMessage(
        `Updated ${item.vaultId} status to ${nextStatus} (v${payload.data?.version ?? item.version + 1}).`,
      );
      await loadEntries();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to update vault entry.",
      );
      setPanelState("error");
    } finally {
      setBusyEntryId(null);
    }
  }

  async function handleDeleteEntry(item: VaultEntryItem) {
    setBusyEntryId(item.id);
    setErrorMessage(null);
    setStatusMessage(null);

    try {
      const response = await fetch(API_ENDPOINT, {
        method: "DELETE",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        cache: "no-store",
        body: JSON.stringify({
          id: item.id,
          teamId,
          expectedVersion: item.version,
        }),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        deleted?: boolean;
        error?: { code?: string; message?: string };
      };

      if (response.status === 503) {
        setErrorMessage(
          payload.error?.message ??
            "Vault service is degraded; delete request could not be completed.",
        );
        setPanelState("degraded");
        return;
      }

      if (!response.ok) {
        setErrorMessage(
          payload.error?.message ??
            `Failed to delete vault entry (HTTP ${response.status}).`,
        );
        setPanelState("error");
        return;
      }

      setStatusMessage(`Deleted ledger entry ${item.id} (${item.vaultId}).`);
      await loadEntries();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to delete vault entry.",
      );
      setPanelState("error");
    } finally {
      setBusyEntryId(null);
    }
  }

  return (
    <section
      aria-label="Zero-Knowledge E2EE Sensitive Vault Mode"
      className="space-y-6 rounded-xl border border-slate-200 bg-white p-6 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Zero-Knowledge E2EE Sensitive Vault Mode
          </h2>
          <p className="text-sm text-slate-500">
            R35-F18 security audit ledger for client-sealed AES-256-GCM
            envelopes (team{" "}
            <span className="font-mono text-slate-700">{teamId}</span>).
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span
            data-testid="e2ee-vault-state"
            className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium uppercase tracking-wide text-slate-700"
          >
            {panelState}
          </span>
          <button
            type="button"
            onClick={() => void loadEntries()}
            disabled={panelState === "loading"}
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            Refresh
          </button>
        </div>
      </div>

      {panelState === "degraded" && (
        <div
          role="alert"
          className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          <strong className="font-semibold">Degraded Vault Mode:</strong>{" "}
          {errorMessage ??
            "One or more vault entries are marked DEGRADED. Review key wrap health before granting new access."}
        </div>
      )}

      {panelState === "error" && errorMessage && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
        >
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={() => void loadEntries()}
            className="shrink-0 rounded border border-rose-300 bg-white px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-100"
          >
            Retry
          </button>
        </div>
      )}

      {statusMessage && (
        <div
          role="status"
          className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800"
        >
          {statusMessage}
        </div>
      )}

      <form
        onSubmit={(e) => void handleCreateEntry(e)}
        className="grid grid-cols-1 gap-4 rounded-lg border border-slate-200 bg-slate-50 p-4 md:grid-cols-2"
      >
        <div>
          <label
            htmlFor="e2ee-vault-id"
            className="block text-xs font-medium text-slate-700"
          >
            Vault ID
          </label>
          <input
            id="e2ee-vault-id"
            type="text"
            required
            value={vaultId}
            onChange={(e) => setVaultId(e.target.value)}
            placeholder="vault-sensitive-01"
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
          />
        </div>

        <div>
          <label
            htmlFor="e2ee-key-wrap-algo"
            className="block text-xs font-medium text-slate-700"
          >
            Key Wrap Algorithm
          </label>
          <select
            id="e2ee-key-wrap-algo"
            value={keyWrapAlgo}
            onChange={(e) => setKeyWrapAlgo(e.target.value as KeyWrapAlgorithm)}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
          >
            {KEY_WRAP_ALGORITHMS.map((algo) => (
              <option key={algo} value={algo}>
                {algo}
              </option>
            ))}
          </select>
        </div>

        <div className="md:col-span-2">
          <label
            htmlFor="e2ee-raw-ciphertext"
            className="block text-xs font-medium text-slate-700"
          >
            Client Ciphertext (optional local SHA-256 helper — never sent to
            server)
          </label>
          <div className="mt-1 flex gap-2">
            <input
              id="e2ee-raw-ciphertext"
              type="text"
              value={rawCiphertextInput}
              onChange={(e) => setRawCiphertextInput(e.target.value)}
              placeholder="Paste base64 ciphertext to hash locally..."
              className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
            />
            <button
              type="button"
              onClick={() => void handleDeriveHashFromCiphertext()}
              className="shrink-0 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              Hash Locally
            </button>
          </div>
        </div>

        <div>
          <label
            htmlFor="e2ee-ciphertext-hash"
            className="block text-xs font-medium text-slate-700"
          >
            Ciphertext SHA-256 Digest (64 hex chars)
          </label>
          <input
            id="e2ee-ciphertext-hash"
            type="text"
            required
            pattern="[a-fA-F0-9]{64}"
            value={ciphertextHash}
            onChange={(e) => setCiphertextHash(e.target.value)}
            placeholder="64-character lowercase hex SHA-256 digest"
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900"
          />
        </div>

        <div>
          <label
            htmlFor="e2ee-idempotency-key"
            className="block text-xs font-medium text-slate-700"
          >
            Idempotency Key
          </label>
          <input
            id="e2ee-idempotency-key"
            type="text"
            required
            value={idempotencyKey}
            onChange={(e) => setIdempotencyKey(e.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900"
          />
        </div>

        <div className="flex items-center justify-end md:col-span-2">
          <button
            type="submit"
            disabled={submitting}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? "Sealing..." : "Seal Vault Entry"}
          </button>
        </div>
      </form>

      {panelState === "loading" && (
        <div className="rounded-lg border border-slate-200 p-6 text-center text-sm text-slate-500">
          Loading security audit ledger...
        </div>
      )}

      {panelState === "empty" && (
        <div className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">
          No zero-knowledge vault ledger entries found for this team yet. Seal
          your first client-encrypted envelope above.
        </div>
      )}

      {items.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>
              Showing {items.length} of {total} ledger entries
            </span>
            <span>Optimistic locking &amp; HMAC-SHA256 checksums active</span>
          </div>
          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-3 py-2 font-medium">Vault / Actor</th>
                  <th className="px-3 py-2 font-medium">
                    Algorithm &amp; Hash
                  </th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium">Version</th>
                  <th className="px-3 py-2 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {items.map((item) => (
                  <tr key={item.id}>
                    <td className="px-3 py-2.5 align-top">
                      <div className="font-medium text-slate-900">
                        {item.vaultId}
                      </div>
                      <div className="font-mono text-[11px] text-slate-500">
                        {item.actorPrincipal} ({item.rebacDecision})
                      </div>
                    </td>
                    <td className="px-3 py-2.5 align-top">
                      <div className="font-medium text-slate-700">
                        {item.keyWrapAlgo}
                      </div>
                      <div
                        title={item.ciphertextHash}
                        className="font-mono text-[11px] text-slate-500"
                      >
                        {item.ciphertextHash.slice(0, 16)}…
                      </div>
                    </td>
                    <td className="px-3 py-2.5 align-top">
                      <span
                        className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusBadgeClass(item.status)}`}
                      >
                        {item.status}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 align-top font-mono text-slate-700">
                      v{item.version}
                    </td>
                    <td className="px-3 py-2.5 align-top text-right">
                      <div className="inline-flex items-center gap-2">
                        <select
                          aria-label={`Change status for ${item.vaultId}`}
                          value={item.status}
                          disabled={busyEntryId === item.id}
                          onChange={(e) =>
                            void handleStatusUpdate(
                              item,
                              e.target.value as E2eeVaultStatus,
                            )
                          }
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800"
                        >
                          {E2EE_VAULT_STATUSES.map((status) => (
                            <option key={status} value={status}>
                              {status}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={busyEntryId === item.id}
                          onClick={() => void handleDeleteEntry(item)}
                          className="rounded border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50"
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
        </div>
      )}
    </section>
  );
}

export default E2eeVaultPanel;
