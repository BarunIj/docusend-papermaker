"use client";

import React, { useCallback, useEffect, useState } from "react";

import type { CrmConnectionPublic, CrmProvider } from "@/lib/crm-sync/types";

export interface CrmConnectionsPanelProps {
  teamId: string;
  initialConnections?: CrmConnectionPublic[];
}

const DEFAULT_SCOPES: Record<CrmProvider, string[]> = {
  HUBSPOT: [
    "crm.objects.contacts.write",
    "crm.objects.deals.write",
    "timeline",
  ],
  PIPEDRIVE: ["deals:full", "contacts:full", "activities:full"],
};

export function CrmConnectionsPanel({
  teamId,
  initialConnections,
}: CrmConnectionsPanelProps): React.ReactElement {
  const [connections, setConnections] = useState<CrmConnectionPublic[]>(
    initialConnections ?? [],
  );
  const [loading, setLoading] = useState<boolean>(
    initialConnections === undefined,
  );
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const [provider, setProvider] = useState<CrmProvider>("HUBSPOT");
  const [accessToken, setAccessToken] = useState<string>("");
  const [refreshToken, setRefreshToken] = useState<string>("");
  const [scopesInput, setScopesInput] = useState<string>(
    DEFAULT_SCOPES.HUBSPOT.join(", "),
  );

  const fetchConnections = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const response = await fetch(
        `/api/v2/teams/${encodeURIComponent(teamId)}/crm-sync/connections`,
        { method: "GET", credentials: "same-origin" },
      );
      const data = (await response.json()) as {
        connections?: CrmConnectionPublic[];
        error?: { message?: string };
      };
      if (!response.ok) {
        throw new Error(
          data.error?.message ?? "Failed to load CRM connections.",
        );
      }
      setConnections(data.connections ?? []);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to load CRM connections.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    if (initialConnections === undefined) {
      void fetchConnections();
    }
  }, [fetchConnections, initialConnections]);

  const handleProviderChange = (nextProvider: CrmProvider) => {
    setProvider(nextProvider);
    setScopesInput(DEFAULT_SCOPES[nextProvider].join(", "));
  };

  const handleConnect = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitting(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const scopes = scopesInput
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);

      const response = await fetch(
        `/api/v2/teams/${encodeURIComponent(teamId)}/crm-sync/connections`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            provider,
            accessToken,
            refreshToken: refreshToken.trim() || null,
            scopes,
          }),
        },
      );

      const data = (await response.json()) as {
        connection?: CrmConnectionPublic;
        error?: { message?: string };
      };

      if (!response.ok || !data.connection) {
        throw new Error(
          data.error?.message ?? `Failed to connect ${provider}.`,
        );
      }

      const saved = data.connection;
      setConnections((prev) => [
        saved,
        ...prev.filter((item) => item.provider !== saved.provider),
      ]);
      setAccessToken("");
      setRefreshToken("");
      setSuccessMessage(`${saved.provider} connection saved and encrypted.`);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to save CRM connection.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevoke = async (targetProvider: CrmProvider) => {
    setSubmitting(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const response = await fetch(
        `/api/v2/teams/${encodeURIComponent(teamId)}/crm-sync/connections?provider=${encodeURIComponent(targetProvider)}`,
        {
          method: "DELETE",
          credentials: "same-origin",
        },
      );

      const data = (await response.json()) as {
        connection?: CrmConnectionPublic;
        error?: { message?: string };
      };

      if (!response.ok || !data.connection) {
        throw new Error(
          data.error?.message ?? `Failed to revoke ${targetProvider}.`,
        );
      }

      const revoked = data.connection;
      setConnections((prev) =>
        prev.map((item) =>
          item.provider === revoked.provider ? revoked : item,
        ),
      );
      setSuccessMessage(`${revoked.provider} connection revoked.`);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to revoke CRM connection.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section
      aria-labelledby="crm-connections-heading"
      className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm"
    >
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h2
            id="crm-connections-heading"
            className="text-lg font-semibold text-slate-900"
          >
            CRM Integrations
          </h2>
          <p className="text-sm text-slate-600">
            Connect HubSpot or Pipedrive to sync document engagement and deal
            activity.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void fetchConnections()}
          disabled={loading || submitting}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Refresh
        </button>
      </div>

      {errorMessage ? (
        <div
          role="alert"
          className="mb-4 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {errorMessage}
        </div>
      ) : null}

      {successMessage ? (
        <div
          role="status"
          aria-live="polite"
          className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
        >
          {successMessage}
        </div>
      ) : null}

      <form onSubmit={handleConnect} className="mb-6 space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="crm-provider-select"
              className="block text-sm font-medium text-slate-700"
            >
              CRM Provider
            </label>
            <select
              id="crm-provider-select"
              value={provider}
              onChange={(e) =>
                handleProviderChange(e.target.value as CrmProvider)
              }
              disabled={submitting}
              className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900"
            >
              <option value="HUBSPOT">HubSpot</option>
              <option value="PIPEDRIVE">Pipedrive</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="crm-scopes-input"
              className="block text-sm font-medium text-slate-700"
            >
              OAuth Scopes (comma-separated)
            </label>
            <input
              id="crm-scopes-input"
              type="text"
              required
              value={scopesInput}
              onChange={(e) => setScopesInput(e.target.value)}
              disabled={submitting}
              className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="crm-access-token"
              className="block text-sm font-medium text-slate-700"
            >
              OAuth Access Token
            </label>
            <input
              id="crm-access-token"
              type="password"
              required
              minLength={8}
              value={accessToken}
              onChange={(e) => setAccessToken(e.target.value)}
              disabled={submitting}
              placeholder="Paste provider OAuth token"
              className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>

          <div>
            <label
              htmlFor="crm-refresh-token"
              className="block text-sm font-medium text-slate-700"
            >
              Refresh Token (optional)
            </label>
            <input
              id="crm-refresh-token"
              type="password"
              value={refreshToken}
              onChange={(e) => setRefreshToken(e.target.value)}
              disabled={submitting}
              placeholder="Optional refresh token"
              className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {submitting ? "Saving..." : `Connect ${provider}`}
        </button>
      </form>

      {loading ? (
        <p role="status" aria-live="polite" className="text-sm text-slate-600">
          Loading CRM connections...
        </p>
      ) : connections.length === 0 ? (
        <div className="rounded-md border border-dashed border-slate-300 p-6 text-center text-sm text-slate-600">
          No CRM integrations configured yet. Connect HubSpot or Pipedrive above
          to begin syncing pipeline events.
        </div>
      ) : (
        <ul className="divide-y divide-slate-200" aria-label="Configured CRMs">
          {connections.map((conn) => (
            <li
              key={conn.id}
              className="flex flex-col justify-between gap-3 py-3 sm:flex-row sm:items-center"
            >
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-medium text-slate-900">
                    {conn.provider}
                  </span>
                  <span
                    className={
                      conn.status === "ACTIVE"
                        ? "rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800"
                        : "rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700"
                    }
                  >
                    {conn.status}
                  </span>
                  <span className="text-xs text-slate-500">
                    v{conn.version}
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-600">
                  Scopes: {conn.scopes.join(", ")}
                </p>
              </div>
              {conn.status === "ACTIVE" ? (
                <button
                  type="button"
                  onClick={() => void handleRevoke(conn.provider)}
                  disabled={submitting}
                  className="rounded-md border border-red-300 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                >
                  Revoke
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
