"use client";

import React, { useCallback, useEffect, useState } from "react";

type AssetKind = "CAD_STEP" | "MESH_3D" | "CODE_REPO";
type PreviewStatus = "READY" | "TILED" | "REVOKED" | "DEGRADED";

interface SandboxedAssetPreviewItem {
  id: string;
  teamId: string;
  idempotencyKey: string;
  assetId: string;
  assetKind: AssetKind;
  sizeBytes: number;
  estimatedLoadMs: number;
  readOnlyWatermark: boolean;
  status: PreviewStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

type PanelState = "loading" | "empty" | "error" | "degraded" | "success";

const API_BASE = "/api/v2/docusend_papermaker/sandboxed-asset-previewer";
const ASSET_KINDS: AssetKind[] = ["CAD_STEP", "MESH_3D", "CODE_REPO"];
const PREVIEW_STATUSES: PreviewStatus[] = [
  "READY",
  "TILED",
  "REVOKED",
  "DEGRADED",
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function SandboxedAssetPreviewerPanel({ teamId }: { teamId: string }) {
  const [items, setItems] = useState<SandboxedAssetPreviewItem[]>([]);
  const [state, setState] = useState<PanelState>("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [isMutating, setIsMutating] = useState(false);

  const [assetId, setAssetId] = useState("");
  const [assetKind, setAssetKind] = useState<AssetKind>("CAD_STEP");
  const [sizeBytes, setSizeBytes] = useState("1048576");
  const [idempotencyKey, setIdempotencyKey] = useState("");

  const loadPreviews = useCallback(async () => {
    setState("loading");
    setErrorMessage(null);
    try {
      const url = `${API_BASE}?teamId=${encodeURIComponent(teamId)}`;
      const response = await fetch(url, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });

      if (response.status === 503) {
        const body = await response.json().catch(() => ({}));
        setState("degraded");
        setErrorMessage(
          body.error ??
            "Sandboxed previewer is currently degraded. Please retry shortly.",
        );
        return;
      }

      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        setState("error");
        setErrorMessage(body.error ?? `Request failed (${response.status}).`);
        return;
      }

      const data = (await response.json()) as {
        previews?: SandboxedAssetPreviewItem[];
      };
      const previews = data.previews ?? [];
      setItems(previews);

      if (previews.length === 0) {
        setState("empty");
      } else if (previews.some((item) => item.status === "DEGRADED")) {
        setState("degraded");
      } else {
        setState("success");
      }
    } catch (error) {
      setState("error");
      setErrorMessage(
        error instanceof Error ? error.message : "Failed to load previews.",
      );
    }
  }, [teamId]);

  useEffect(() => {
    void loadPreviews();
  }, [loadPreviews]);

  async function handleCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsMutating(true);
    setErrorMessage(null);
    setStatusNotice(null);

    try {
      const parsedSize = Number.parseInt(sizeBytes, 10);
      const effectiveKey =
        idempotencyKey.trim() ||
        `f62-${assetId.trim() || "asset"}-${Date.now()}`;

      const response = await fetch(API_BASE, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          idempotencyKey: effectiveKey,
          assetId: assetId.trim(),
          assetKind,
          sizeBytes: Number.isNaN(parsedSize) ? -1 : parsedSize,
          readOnlyWatermark: true,
        }),
      });

      const body = await response.json().catch(() => ({}));
      if (response.status === 503) {
        setState("degraded");
        setErrorMessage(body.error ?? "Service temporarily degraded.");
        return;
      }
      if (!response.ok) {
        setState("error");
        setErrorMessage(body.error ?? `Create failed (${response.status}).`);
        return;
      }

      setAssetId("");
      setIdempotencyKey("");
      setStatusNotice(
        body.idempotentReplay
          ? "Replayed existing preview (idempotency match)."
          : "Sandboxed preview created.",
      );
      await loadPreviews();
    } catch (error) {
      setState("error");
      setErrorMessage(
        error instanceof Error ? error.message : "Failed to create preview.",
      );
    } finally {
      setIsMutating(false);
    }
  }

  async function handleStatusChange(
    item: SandboxedAssetPreviewItem,
    nextStatus: PreviewStatus,
  ) {
    setIsMutating(true);
    setErrorMessage(null);
    setStatusNotice(null);

    try {
      const response = await fetch(API_BASE, {
        method: "PATCH",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          id: item.id,
          status: nextStatus,
          expectedVersion: item.version,
        }),
      });

      const body = await response.json().catch(() => ({}));
      if (response.status === 503) {
        setState("degraded");
        setErrorMessage(body.error ?? "Service temporarily degraded.");
        return;
      }
      if (!response.ok) {
        setState("error");
        setErrorMessage(body.error ?? `Update failed (${response.status}).`);
        return;
      }

      setStatusNotice(`Updated ${item.assetId} to ${nextStatus}.`);
      await loadPreviews();
    } catch (error) {
      setState("error");
      setErrorMessage(
        error instanceof Error ? error.message : "Failed to update status.",
      );
    } finally {
      setIsMutating(false);
    }
  }

  async function handleDelete(item: SandboxedAssetPreviewItem) {
    setIsMutating(true);
    setErrorMessage(null);
    setStatusNotice(null);

    try {
      const url = `${API_BASE}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(item.id)}`;
      const response = await fetch(url, {
        method: "DELETE",
        credentials: "same-origin",
        cache: "no-store",
      });

      const body = await response.json().catch(() => ({}));
      if (response.status === 503) {
        setState("degraded");
        setErrorMessage(body.error ?? "Service temporarily degraded.");
        return;
      }
      if (!response.ok) {
        setState("error");
        setErrorMessage(body.error ?? `Delete failed (${response.status}).`);
        return;
      }

      setStatusNotice(`Deleted preview for ${item.assetId}.`);
      await loadPreviews();
    } catch (error) {
      setState("error");
      setErrorMessage(
        error instanceof Error ? error.message : "Failed to delete preview.",
      );
    } finally {
      setIsMutating(false);
    }
  }

  return (
    <section
      className="space-y-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm"
      data-testid="sandboxed-asset-previewer-panel"
      data-state={state}
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Sandboxed Asset Previewer (R35-F62)
          </h2>
          <p className="text-xs text-slate-500">
            Zero-clone server-tiled CAD, 3D mesh, and code repository previews
            with read-only watermarks and a 3s load SLA.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadPreviews()}
          disabled={state === "loading" || isMutating}
          className="rounded border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Refresh
        </button>
      </header>

      <form
        onSubmit={(event) => void handleCreate(event)}
        className="grid grid-cols-1 gap-2 rounded-md bg-slate-50 p-3 sm:grid-cols-5"
      >
        <input
          type="text"
          required
          value={assetId}
          onChange={(e) => setAssetId(e.target.value)}
          placeholder="Asset ID (e.g. repo-42)"
          className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
        />
        <select
          value={assetKind}
          onChange={(e) => setAssetKind(e.target.value as AssetKind)}
          className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
        >
          {ASSET_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {kind}
            </option>
          ))}
        </select>
        <input
          type="number"
          min={0}
          max={52428800}
          required
          value={sizeBytes}
          onChange={(e) => setSizeBytes(e.target.value)}
          placeholder="Size (bytes)"
          className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
        />
        <input
          type="text"
          value={idempotencyKey}
          onChange={(e) => setIdempotencyKey(e.target.value)}
          placeholder="Idempotency key (optional)"
          className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
        />
        <button
          type="submit"
          disabled={isMutating || !assetId.trim()}
          className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {isMutating ? "Working..." : "Create Preview"}
        </button>
      </form>

      {statusNotice && (
        <div
          role="status"
          className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800"
        >
          {statusNotice}
        </div>
      )}

      {state === "degraded" && (
        <div
          role="alert"
          className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900"
        >
          {errorMessage ??
            "Previewer is operating in degraded mode. Some previews may be tiled or delayed."}
        </div>
      )}

      {state === "error" && (
        <div
          role="alert"
          className="rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800"
        >
          {errorMessage ?? "An unexpected error occurred."}
        </div>
      )}

      {state === "loading" && (
        <div className="py-6 text-center text-xs text-slate-500">
          Loading sandboxed asset previews...
        </div>
      )}

      {state === "empty" && (
        <div className="rounded border border-dashed border-slate-200 py-8 text-center text-xs text-slate-500">
          No sandboxed asset previews found for this team. Create one above to
          generate a server-tiled preview plan.
        </div>
      )}

      {items.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-600">
                <th className="py-2 pr-3 font-medium">Asset</th>
                <th className="py-2 pr-3 font-medium">Kind</th>
                <th className="py-2 pr-3 font-medium">Size</th>
                <th className="py-2 pr-3 font-medium">Est. Load</th>
                <th className="py-2 pr-3 font-medium">Watermark</th>
                <th className="py-2 pr-3 font-medium">Status</th>
                <th className="py-2 pr-3 font-medium">Version</th>
                <th className="py-2 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id} className="border-b border-slate-100">
                  <td className="py-2 pr-3 font-mono text-slate-900">
                    {item.assetId}
                  </td>
                  <td className="py-2 pr-3">{item.assetKind}</td>
                  <td className="py-2 pr-3">{formatBytes(item.sizeBytes)}</td>
                  <td className="py-2 pr-3">{item.estimatedLoadMs} ms</td>
                  <td className="py-2 pr-3">
                    {item.readOnlyWatermark ? "Read-only" : "Disabled"}
                  </td>
                  <td className="py-2 pr-3">
                    <select
                      aria-label={`Status for ${item.assetId}`}
                      value={item.status}
                      disabled={isMutating}
                      onChange={(e) =>
                        void handleStatusChange(
                          item,
                          e.target.value as PreviewStatus,
                        )
                      }
                      className="rounded border border-slate-300 bg-white px-2 py-0.5 text-xs"
                    >
                      {PREVIEW_STATUSES.map((statusOption) => (
                        <option key={statusOption} value={statusOption}>
                          {statusOption}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="py-2 pr-3">v{item.version}</td>
                  <td className="py-2">
                    <button
                      type="button"
                      disabled={isMutating}
                      onClick={() => void handleDelete(item)}
                      className="rounded border border-red-200 px-2 py-0.5 text-xs text-red-700 hover:bg-red-50 disabled:opacity-50"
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
