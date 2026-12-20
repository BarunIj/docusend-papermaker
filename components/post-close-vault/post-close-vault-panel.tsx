"use client";

import React, { useCallback, useEffect, useState } from "react";
import type {
  PostCloseVaultView,
  StorageTier,
} from "@/lib/post-close-vault/types";

export interface PostCloseVaultPanelProps {
  teamId: string;
  initialDealId?: string;
}

const API_BASE = "/api/v2/docusend_papermaker/post-close-vault";

export function PostCloseVaultPanel({
  teamId,
  initialDealId = "",
}: PostCloseVaultPanelProps) {
  const [vaults, setVaults] = useState<PostCloseVaultView[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [degradedMode, setDegradedMode] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);

  const [dealId, setDealId] = useState<string>(initialDealId);
  const [title, setTitle] = useState<string>("");
  const [storageTier, setStorageTier] =
    useState<StorageTier>("R2_COLD_ARCHIVE");
  const [closingBinderDigest, setClosingBinderDigest] = useState<string>("");
  const [wormSealed, setWormSealed] = useState<boolean>(false);

  const fetchVaults = useCallback(async () => {
    if (!teamId) {
      setVaults([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ teamId });
      const res = await fetch(`${API_BASE}?${params.toString()}`, {
        method: "GET",
        cache: "no-store",
      });
      const payload = (await res.json()) as {
        vaults?: PostCloseVaultView[];
        degradedMode?: boolean;
        message?: string;
        error?: string;
      };
      if (!res.ok) {
        if (res.status === 503 || payload.error === "CIRCUIT_BREAKER_OPEN") {
          setDegradedMode(true);
        }
        setError(payload.message ?? payload.error ?? "Failed to load vaults.");
        return;
      }
      setVaults(payload.vaults ?? []);
      setDegradedMode(Boolean(payload.degradedMode));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Network error loading vaults.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void fetchVaults();
  }, [fetchVaults]);

  const handleCreate = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(API_BASE, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": `ui-${Date.now()}`,
        },
        body: JSON.stringify({
          teamId,
          dealId: dealId.trim(),
          title: title.trim(),
          storageTier,
          closingBinderDigest: closingBinderDigest.trim(),
          wormSealed,
          covenants: [],
          earnoutMilestones: [],
        }),
      });
      const payload = (await res.json()) as {
        message?: string;
        error?: string;
      };
      if (!res.ok) {
        if (res.status === 503) setDegradedMode(true);
        setError(payload.message ?? payload.error ?? "Failed to create vault.");
        return;
      }
      setTitle("");
      setClosingBinderDigest("");
      setWormSealed(false);
      await fetchVaults();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Network error creating vault.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleSeal = async (vault: PostCloseVaultView) => {
    setError(null);
    try {
      const res = await fetch(API_BASE, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          id: vault.id,
          expectedVersion: vault.version,
          wormSealed: true,
        }),
      });
      const payload = (await res.json()) as {
        message?: string;
        error?: string;
      };
      if (!res.ok) {
        if (res.status === 503) setDegradedMode(true);
        setError(payload.message ?? payload.error ?? "Failed to seal vault.");
        return;
      }
      await fetchVaults();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Network error sealing vault.",
      );
    }
  };

  const handleDelete = async (vault: PostCloseVaultView) => {
    setError(null);
    try {
      const res = await fetch(API_BASE, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          id: vault.id,
          expectedVersion: vault.version,
        }),
      });
      const payload = (await res.json()) as {
        message?: string;
        error?: string;
      };
      if (!res.ok) {
        if (res.status === 503) setDegradedMode(true);
        setError(payload.message ?? payload.error ?? "Failed to delete vault.");
        return;
      }
      await fetchVaults();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Network error deleting vault.",
      );
    }
  };

  return (
    <section
      aria-label="Post-Close Transition & Earnout Handover Vault"
      className="space-y-6 rounded-xl border border-slate-200 bg-white p-6 shadow-sm"
    >
      <div className="flex items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Post-Close Transition &amp; Earnout Handover Vault
          </h2>
          <p className="text-sm text-slate-600">
            7-year WORM-sealed closing binder PDF/A digests, covenant tracking,
            and earnout milestone DAGs.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void fetchVaults()}
          disabled={loading}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Refresh
        </button>
      </div>

      {degradedMode && (
        <div
          role="status"
          className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          Service is currently operating in degraded mode (circuit breaker
          open). Some mutations may be temporarily unavailable.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-md border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {error}
        </div>
      )}

      <form
        onSubmit={(e) => void handleCreate(e)}
        className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 sm:grid-cols-2"
      >
        <input
          type="text"
          required
          placeholder="Deal ID"
          value={dealId}
          onChange={(e) => setDealId(e.target.value)}
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
        />
        <input
          type="text"
          required
          placeholder="Vault Title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
        />
        <input
          type="text"
          required
          placeholder="Closing Binder PDF/A SHA-256 Digest (or content)"
          value={closingBinderDigest}
          onChange={(e) => setClosingBinderDigest(e.target.value)}
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm sm:col-span-2"
        />
        <select
          value={storageTier}
          onChange={(e) => setStorageTier(e.target.value as StorageTier)}
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
        >
          <option value="R2_COLD_ARCHIVE">R2 Cold Archive</option>
          <option value="S3_GLACIER_DEEP">S3 Glacier Deep Archive</option>
        </select>
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input
            type="checkbox"
            checked={wormSealed}
            onChange={(e) => setWormSealed(e.target.checked)}
          />
          Apply 7-year WORM Retention Lock
        </label>
        <div className="sm:col-span-2">
          <button
            type="submit"
            disabled={submitting}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? "Creating..." : "Create Handover Vault"}
          </button>
        </div>
      </form>

      {loading ? (
        <div className="py-8 text-center text-sm text-slate-500">
          Loading handover vaults...
        </div>
      ) : vaults.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 py-10 text-center text-sm text-slate-500">
          No post-close handover vaults found for this team.
        </div>
      ) : (
        <ul className="space-y-3">
          {vaults.map((vault) => (
            <li
              key={vault.id}
              className="flex flex-col gap-3 rounded-lg border border-slate-200 p-4 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-slate-900">
                    {vault.title}
                  </span>
                  <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                    {vault.status}
                  </span>
                  <span className="rounded bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-700">
                    {vault.storageTier}
                  </span>
                  {vault.wormSealed && (
                    <span className="rounded bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">
                      WORM Locked until{" "}
                      {new Date(vault.wormRetentionUntil).toLocaleDateString()}
                    </span>
                  )}
                </div>
                <p className="truncate text-xs text-slate-500">
                  Deal: {vault.dealId} · v{vault.version} · Digest:{" "}
                  {vault.closingBinderDigest.slice(0, 16)}…
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {!vault.wormSealed && (
                  <button
                    type="button"
                    onClick={() => void handleSeal(vault)}
                    className="rounded-md border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100"
                  >
                    Seal WORM
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleDelete(vault)}
                  className="rounded-md border border-red-300 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50"
                >
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
