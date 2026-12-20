"use client";

import React, { useCallback, useEffect, useState } from "react";

type WatermarkGridStatus = "ACTIVE" | "ROTATED" | "REVOKED" | "DEGRADED";

interface WatermarkGridItem {
  id: string;
  teamId: string;
  documentId: string;
  forensicHash: string;
  luminanceAlpha: number;
  gridDensity: number;
  status: WatermarkGridStatus;
  version: number;
  auditChecksum: string;
  createdAt: string;
  updatedAt: string;
}

const API_ENDPOINT = "/api/v2/docusend_papermaker/forensic-watermark-grid";

export function ForensicWatermarkGridPanel({ teamId }: { teamId: string }) {
  const [items, setItems] = useState<WatermarkGridItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [degraded, setDegraded] = useState<boolean>(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);

  const [documentId, setDocumentId] = useState<string>("");
  const [viewerEmail, setViewerEmail] = useState<string>("");
  const [viewerIp, setViewerIp] = useState<string>("");
  const [ambientLuminance, setAmbientLuminance] = useState<string>("0.5");
  const [gridDensity, setGridDensity] = useState<string>("6");

  const loadGrids = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(
        `${API_ENDPOINT}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          credentials: "include",
          headers: { accept: "application/json" },
          cache: "no-store",
        },
      );
      const data = (await response.json()) as {
        items?: WatermarkGridItem[];
        error?: string;
      };
      if (!response.ok) {
        if (response.status === 503) {
          setDegraded(true);
        }
        setError(
          data.error ?? `Failed to load watermark grids (${response.status}).`,
        );
        return;
      }
      const nextItems = data.items ?? [];
      setItems(nextItems);
      setDegraded(nextItems.some((item) => item.status === "DEGRADED"));
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to reach watermark grid API.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    if (teamId) {
      void loadGrids();
    }
  }, [teamId, loadGrids]);

  async function handleCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    setSuccessMessage(null);
    try {
      const idempotencyKey =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `f52-${Date.now()}`;
      const response = await fetch(API_ENDPOINT, {
        method: "POST",
        credentials: "include",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          teamId,
          idempotencyKey,
          documentId: documentId.trim(),
          viewerEmail: viewerEmail.trim(),
          viewerIp: viewerIp.trim(),
          ambientLuminance: Number(ambientLuminance),
          gridDensity: Number(gridDensity),
        }),
      });
      const data = (await response.json()) as {
        item?: WatermarkGridItem;
        degraded?: boolean;
        replayed?: boolean;
        error?: string;
      };
      if (!response.ok) {
        if (response.status === 503) {
          setDegraded(true);
        }
        setError(
          data.error ?? `Failed to create watermark grid (${response.status}).`,
        );
        return;
      }
      if (data.degraded) {
        setDegraded(true);
      }
      setSuccessMessage(
        data.replayed
          ? "Idempotent replay returned existing watermark grid."
          : "Dynamic anti-camera forensic watermark grid created.",
      );
      setDocumentId("");
      setViewerEmail("");
      setViewerIp("");
      await loadGrids();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to create watermark grid.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleUpdateStatus(
    item: WatermarkGridItem,
    nextStatus: WatermarkGridStatus,
  ) {
    setError(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(API_ENDPOINT, {
        method: "PATCH",
        credentials: "include",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          teamId,
          id: item.id,
          expectedVersion: item.version,
          status: nextStatus,
        }),
      });
      const data = (await response.json()) as {
        degraded?: boolean;
        error?: string;
      };
      if (!response.ok) {
        if (response.status === 503) {
          setDegraded(true);
        }
        setError(data.error ?? `Failed to update status (${response.status}).`);
        return;
      }
      if (data.degraded || nextStatus === "DEGRADED") {
        setDegraded(true);
      }
      setSuccessMessage(`Watermark grid ${item.id} updated to ${nextStatus}.`);
      await loadGrids();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update status.");
    }
  }

  async function handleDelete(item: WatermarkGridItem) {
    setError(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(
        `${API_ENDPOINT}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(item.id)}`,
        {
          method: "DELETE",
          credentials: "include",
          headers: { accept: "application/json" },
        },
      );
      const data = (await response.json()) as { error?: string };
      if (!response.ok) {
        setError(
          data.error ?? `Failed to delete watermark grid (${response.status}).`,
        );
        return;
      }
      setSuccessMessage(`Watermark grid ${item.id} deleted.`);
      await loadGrids();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to delete watermark grid.",
      );
    }
  }

  return (
    <section
      aria-label="Dynamic Anti-Camera Forensic Watermark Grid"
      className="space-y-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm"
    >
      <header className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Dynamic Anti-Camera Forensic Watermark Grid (R35-F52)
          </h2>
          <p className="text-sm text-slate-600">
            Luminance-adaptive alpha (0.08–0.35) with SHA-256 forensic
            steganography.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadGrids()}
          className="rounded border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          Refresh
        </button>
      </header>

      {degraded && (
        <div
          role="status"
          className="rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
        >
          Service degraded: one or more watermark grids are in DEGRADED mode or
          the circuit breaker opened.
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

      <form
        onSubmit={(event) => void handleCreate(event)}
        className="grid grid-cols-1 gap-3 rounded border border-slate-200 bg-slate-50 p-3 md:grid-cols-3"
      >
        <label className="flex flex-col text-xs font-medium text-slate-700">
          Document ID
          <input
            type="text"
            required
            value={documentId}
            onChange={(e) => setDocumentId(e.target.value)}
            placeholder="doc_123"
            className="mt-1 rounded border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>
        <label className="flex flex-col text-xs font-medium text-slate-700">
          Viewer Email
          <input
            type="email"
            required
            value={viewerEmail}
            onChange={(e) => setViewerEmail(e.target.value)}
            placeholder="viewer@example.com"
            className="mt-1 rounded border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>
        <label className="flex flex-col text-xs font-medium text-slate-700">
          Viewer IP
          <input
            type="text"
            required
            value={viewerIp}
            onChange={(e) => setViewerIp(e.target.value)}
            placeholder="203.0.113.10"
            className="mt-1 rounded border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>
        <label className="flex flex-col text-xs font-medium text-slate-700">
          Ambient Luminance (0.0 – 1.0)
          <input
            type="number"
            min={0}
            max={1}
            step={0.05}
            value={ambientLuminance}
            onChange={(e) => setAmbientLuminance(e.target.value)}
            className="mt-1 rounded border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>
        <label className="flex flex-col text-xs font-medium text-slate-700">
          Grid Density (2 – 24)
          <input
            type="number"
            min={2}
            max={24}
            step={1}
            value={gridDensity}
            onChange={(e) => setGridDensity(e.target.value)}
            className="mt-1 rounded border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>
        <div className="flex items-end">
          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? "Creating..." : "Create Watermark Grid"}
          </button>
        </div>
      </form>

      {loading ? (
        <div className="py-6 text-center text-sm text-slate-500">
          Loading forensic watermark grids...
        </div>
      ) : items.length === 0 ? (
        <div className="rounded border border-dashed border-slate-300 py-6 text-center text-sm text-slate-500">
          No forensic watermark grids found for this team.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                <th className="py-2 pr-3">Document</th>
                <th className="py-2 pr-3">Forensic Hash</th>
                <th className="py-2 pr-3">Alpha</th>
                <th className="py-2 pr-3">Density</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 pr-3">Ver</th>
                <th className="py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id} className="border-b border-slate-100">
                  <td className="py-2 pr-3 font-medium text-slate-900">
                    {item.documentId}
                  </td>
                  <td className="py-2 pr-3 font-mono text-xs text-slate-600">
                    {item.forensicHash.slice(0, 16)}…
                  </td>
                  <td className="py-2 pr-3">
                    {item.luminanceAlpha.toFixed(2)}
                  </td>
                  <td className="py-2 pr-3">
                    {item.gridDensity}×{item.gridDensity}
                  </td>
                  <td className="py-2 pr-3">
                    <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                      {item.status}
                    </span>
                  </td>
                  <td className="py-2 pr-3">v{item.version}</td>
                  <td className="space-x-2 py-2 text-right">
                    <select
                      aria-label={`Status for ${item.id}`}
                      value={item.status}
                      onChange={(e) =>
                        void handleUpdateStatus(
                          item,
                          e.target.value as WatermarkGridStatus,
                        )
                      }
                      className="rounded border border-slate-300 px-1.5 py-1 text-xs"
                    >
                      <option value="ACTIVE">ACTIVE</option>
                      <option value="ROTATED">ROTATED</option>
                      <option value="REVOKED">REVOKED</option>
                      <option value="DEGRADED">DEGRADED</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => void handleDelete(item)}
                      className="rounded border border-red-200 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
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
