"use client";

import React, { useCallback, useEffect, useState } from "react";

const ALLOWED_CAPABILITIES = [
  "document.read",
  "webhook.emit",
  "watermark.render",
  "analytics.read",
] as const;

type ExtensionStatus = "ENABLED" | "DISABLED" | "SUSPENDED" | "DEGRADED";

interface ExtensionItem {
  id: string;
  teamId: string;
  idempotencyKey: string;
  pluginKey: string;
  hookPoint: string;
  capabilitiesJson: string[];
  coldStartMs: number;
  status: ExtensionStatus;
  version: number;
  auditChecksum: string;
  createdAt: string;
  updatedAt: string;
}

type ViewState = "loading" | "empty" | "error" | "degraded" | "success";

const API_BASE = "/api/v2/docusend_papermaker/plugin-runtime";

export function PluginRuntimePanel({ teamId }: { teamId: string }) {
  const [items, setItems] = useState<ExtensionItem[]>([]);
  const [viewState, setViewState] = useState<ViewState>("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [pluginKey, setPluginKey] = useState("");
  const [hookPoint, setHookPoint] = useState("document.after_sign");
  const [coldStartMs, setColdStartMs] = useState("12");
  const [selectedCaps, setSelectedCaps] = useState<string[]>(["document.read"]);

  const loadExtensions = useCallback(async () => {
    setViewState("loading");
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
      const json = (await response.json()) as {
        data?: ExtensionItem[];
        error?: { message?: string };
      };
      if (!response.ok) {
        setViewState("error");
        setErrorMessage(
          json.error?.message ??
            `Failed to load extensions (${response.status}).`,
        );
        return;
      }
      const rows = Array.isArray(json.data) ? json.data : [];
      setItems(rows);
      if (rows.length === 0) {
        setViewState("empty");
      } else if (
        rows.some((row) => row.status === "DEGRADED" || row.coldStartMs >= 20)
      ) {
        setViewState("degraded");
      } else {
        setViewState("success");
      }
    } catch (error) {
      setViewState("error");
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Network error loading plugin runtime extensions.",
      );
    }
  }, [teamId]);

  useEffect(() => {
    if (teamId) {
      void loadExtensions();
    }
  }, [teamId, loadExtensions]);

  const toggleCapability = (capability: string) => {
    setSelectedCaps((prev) =>
      prev.includes(capability)
        ? prev.filter((item) => item !== capability)
        : [...prev, capability],
    );
  };

  const handleCreate = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitting(true);
    setErrorMessage(null);
    setActionNotice(null);

    const parsedColdStart = Number.parseInt(coldStartMs, 10);
    const idempotencyKey = `${teamId}:${pluginKey.trim()}:${Date.now()}`;

    try {
      const response = await fetch(API_BASE, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          idempotencyKey,
          pluginKey: pluginKey.trim(),
          hookPoint: hookPoint.trim(),
          capabilities: selectedCaps,
          coldStartMs: Number.isNaN(parsedColdStart) ? 12 : parsedColdStart,
          payload: {},
        }),
      });
      const json = (await response.json()) as {
        coldStartSlaBreached?: boolean;
        error?: { message?: string };
      };
      if (!response.ok) {
        setErrorMessage(
          json.error?.message ?? `Install failed (${response.status}).`,
        );
        return;
      }
      setPluginKey("");
      setActionNotice(
        json.coldStartSlaBreached
          ? "Extension installed in DEGRADED state (cold start >= 20ms SLA)."
          : "Extension installed successfully.",
      );
      await loadExtensions();
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Failed to install extension.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleStatusUpdate = async (
    item: ExtensionItem,
    nextStatus: ExtensionStatus,
  ) => {
    setErrorMessage(null);
    setActionNotice(null);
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
        }),
      });
      const json = (await response.json()) as {
        error?: { message?: string };
      };
      if (!response.ok) {
        setErrorMessage(
          json.error?.message ?? `Status update failed (${response.status}).`,
        );
        return;
      }
      setActionNotice(
        `Updated ${item.pluginKey} to ${nextStatus} (v${item.version + 1}).`,
      );
      await loadExtensions();
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Failed to update extension status.",
      );
    }
  };

  const handleDelete = async (item: ExtensionItem) => {
    setErrorMessage(null);
    setActionNotice(null);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(item.id)}`,
        {
          method: "DELETE",
          credentials: "include",
        },
      );
      const json = (await response.json()) as {
        error?: { message?: string };
      };
      if (!response.ok) {
        setErrorMessage(
          json.error?.message ?? `Delete failed (${response.status}).`,
        );
        return;
      }
      setActionNotice(`Removed extension ${item.pluginKey}.`);
      await loadExtensions();
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Failed to delete extension.",
      );
    }
  };

  return (
    <section
      aria-label="Sandboxed Plugin Runtime"
      className="space-y-6 rounded-lg border border-gray-200 bg-white p-6"
    >
      <header className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">
            Sandboxed Plugin &amp; Marketplace Hook Runtime
          </h2>
          <p className="text-sm text-gray-600">
            R35-F32 &middot; Allowed capabilities only &middot; &lt;20ms
            cold-start SLA
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadExtensions()}
          className="rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50"
        >
          Refresh
        </button>
      </header>

      {actionNotice && (
        <div
          role="status"
          className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800"
        >
          {actionNotice}
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
        >
          {errorMessage}
        </div>
      )}

      {viewState === "degraded" && (
        <div
          role="status"
          className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800"
        >
          Degraded runtime detected: one or more installed extensions breached
          the 20ms cold-start SLA or are marked DEGRADED.
        </div>
      )}

      <form
        onSubmit={(event) => void handleCreate(event)}
        className="space-y-4 rounded border border-gray-100 bg-gray-50 p-4"
      >
        <h3 className="text-sm font-medium text-gray-900">Install extension</h3>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block text-sm">
            <span className="text-gray-700">Plugin Key</span>
            <input
              type="text"
              required
              value={pluginKey}
              onChange={(event) => setPluginKey(event.target.value)}
              placeholder="acme.watermark"
              className="mt-1 w-full rounded border border-gray-300 px-2.5 py-1.5 text-sm"
            />
          </label>
          <label className="block text-sm">
            <span className="text-gray-700">Hook Point</span>
            <input
              type="text"
              required
              value={hookPoint}
              onChange={(event) => setHookPoint(event.target.value)}
              placeholder="document.after_sign"
              className="mt-1 w-full rounded border border-gray-300 px-2.5 py-1.5 text-sm"
            />
          </label>
          <label className="block text-sm">
            <span className="text-gray-700">Cold Start (ms)</span>
            <input
              type="number"
              min={0}
              max={60000}
              value={coldStartMs}
              onChange={(event) => setColdStartMs(event.target.value)}
              className="mt-1 w-full rounded border border-gray-300 px-2.5 py-1.5 text-sm"
            />
          </label>
        </div>
        <fieldset>
          <legend className="text-sm text-gray-700">
            Allowed Capabilities
          </legend>
          <div className="mt-1 flex flex-wrap gap-3">
            {ALLOWED_CAPABILITIES.map((cap) => (
              <label
                key={cap}
                className="inline-flex items-center gap-1.5 text-sm"
              >
                <input
                  type="checkbox"
                  checked={selectedCaps.includes(cap)}
                  onChange={() => toggleCapability(cap)}
                />
                <span>{cap}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <button
          type="submit"
          disabled={submitting || selectedCaps.length === 0}
          className="rounded bg-gray-900 px-4 py-1.5 text-sm font-medium text-white disabled:opacity-50"
        >
          {submitting ? "Installing..." : "Install Extension"}
        </button>
      </form>

      {viewState === "loading" && (
        <p className="text-sm text-gray-500">Loading installed extensions...</p>
      )}

      {viewState === "empty" && (
        <p className="rounded border border-dashed border-gray-300 p-6 text-center text-sm text-gray-500">
          No sandboxed extensions installed for this team yet.
        </p>
      )}

      {items.length > 0 && (
        <ul className="divide-y divide-gray-200">
          {items.map((item) => (
            <li
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-4 py-3"
            >
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-gray-900">
                    {item.pluginKey}
                  </span>
                  <span className="rounded bg-gray-100 px-2 py-0.5 text-xs text-gray-700">
                    {item.status}
                  </span>
                  <span className="text-xs text-gray-500">v{item.version}</span>
                </div>
                <p className="text-xs text-gray-600">
                  Hook: {item.hookPoint} &middot; Cold start: {item.coldStartMs}
                  ms &middot; Caps: {item.capabilitiesJson.join(", ")}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <select
                  aria-label={`Status for ${item.pluginKey}`}
                  value={item.status}
                  onChange={(event) =>
                    void handleStatusUpdate(
                      item,
                      event.target.value as ExtensionStatus,
                    )
                  }
                  className="rounded border border-gray-300 px-2 py-1 text-xs"
                >
                  <option value="ENABLED">ENABLED</option>
                  <option value="DISABLED">DISABLED</option>
                  <option value="SUSPENDED">SUSPENDED</option>
                  <option value="DEGRADED">DEGRADED</option>
                </select>
                <button
                  type="button"
                  onClick={() => void handleDelete(item)}
                  className="rounded border border-red-200 px-2.5 py-1 text-xs text-red-700 hover:bg-red-50"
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

export default PluginRuntimePanel;
