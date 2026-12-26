"use client";

import React, { useCallback, useEffect, useState } from "react";

import {
  CRM_EVENT_TYPES,
  type CrmEventType,
  type CrmWebhookEndpointPublic,
} from "@/lib/crm-sync/types";

export interface WebhookSubscriptionsPanelProps {
  teamId: string;
  initialWebhooks?: CrmWebhookEndpointPublic[];
}

export function WebhookSubscriptionsPanel({
  teamId,
  initialWebhooks,
}: WebhookSubscriptionsPanelProps): React.ReactElement {
  const [webhooks, setWebhooks] = useState<CrmWebhookEndpointPublic[]>(
    initialWebhooks ?? [],
  );
  const [loading, setLoading] = useState<boolean>(
    initialWebhooks === undefined,
  );
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const [targetUrl, setTargetUrl] = useState<string>("");
  const [signingSecret, setSigningSecret] = useState<string>("");
  const [selectedEvents, setSelectedEvents] = useState<CrmEventType[]>([
    "document.viewed",
    "lead.hot",
  ]);

  const fetchWebhooks = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const response = await fetch(
        `/api/v2/teams/${encodeURIComponent(teamId)}/crm-sync/webhooks`,
        { method: "GET", credentials: "same-origin" },
      );
      const data = (await response.json()) as {
        webhooks?: CrmWebhookEndpointPublic[];
        error?: { message?: string };
      };
      if (!response.ok) {
        throw new Error(
          data.error?.message ?? "Failed to load webhook subscriptions.",
        );
      }
      setWebhooks(data.webhooks ?? []);
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Failed to load webhook subscriptions.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    if (initialWebhooks === undefined) {
      void fetchWebhooks();
    }
  }, [fetchWebhooks, initialWebhooks]);

  const toggleEvent = (eventType: CrmEventType) => {
    setSelectedEvents((prev) =>
      prev.includes(eventType)
        ? prev.filter((item) => item !== eventType)
        : [...prev, eventType],
    );
  };

  const handleRegister = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitting(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const response = await fetch(
        `/api/v2/teams/${encodeURIComponent(teamId)}/crm-sync/webhooks`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            targetUrl,
            signingSecret,
            events: selectedEvents,
            active: true,
          }),
        },
      );

      const data = (await response.json()) as {
        webhook?: CrmWebhookEndpointPublic;
        error?: { message?: string };
      };

      if (!response.ok || !data.webhook) {
        throw new Error(
          data.error?.message ?? "Failed to register webhook endpoint.",
        );
      }

      const created = data.webhook;
      setWebhooks((prev) => [created, ...prev]);
      setTargetUrl("");
      setSigningSecret("");
      setSuccessMessage("Webhook subscription registered with HMAC signing.");
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Failed to register webhook endpoint.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section
      aria-labelledby="crm-webhooks-heading"
      className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm"
    >
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h2
            id="crm-webhooks-heading"
            className="text-lg font-semibold text-slate-900"
          >
            Zapier &amp; Make Webhook Subscriptions
          </h2>
          <p className="text-sm text-slate-600">
            Deliver HMAC-SHA256 signed pipeline events to Zapier, Make, or
            custom HTTPS endpoints.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void fetchWebhooks()}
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

      <form onSubmit={handleRegister} className="mb-6 space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="webhook-target-url"
              className="block text-sm font-medium text-slate-700"
            >
              HTTPS Target URL
            </label>
            <input
              id="webhook-target-url"
              type="url"
              required
              value={targetUrl}
              onChange={(e) => setTargetUrl(e.target.value)}
              disabled={submitting}
              placeholder="https://hooks.zapier.com/hooks/catch/..."
              className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>

          <div>
            <label
              htmlFor="webhook-signing-secret"
              className="block text-sm font-medium text-slate-700"
            >
              Signing Secret (min 16 chars)
            </label>
            <input
              id="webhook-signing-secret"
              type="password"
              required
              minLength={16}
              value={signingSecret}
              onChange={(e) => setSigningSecret(e.target.value)}
              disabled={submitting}
              placeholder="Enter HMAC signing secret"
              className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>
        </div>

        <fieldset>
          <legend className="text-sm font-medium text-slate-700">
            Subscribed Events
          </legend>
          <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {CRM_EVENT_TYPES.map((eventType) => {
              const checked = selectedEvents.includes(eventType);
              return (
                <label
                  key={eventType}
                  className="flex items-center gap-2 text-sm text-slate-700"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={submitting}
                    onChange={() => toggleEvent(eventType)}
                    className="h-4 w-4 rounded border-slate-300"
                  />
                  <span>{eventType}</span>
                </label>
              );
            })}
          </div>
        </fieldset>

        <button
          type="submit"
          disabled={submitting || selectedEvents.length === 0}
          className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {submitting ? "Registering..." : "Add Webhook Endpoint"}
        </button>
      </form>

      {loading ? (
        <p role="status" aria-live="polite" className="text-sm text-slate-600">
          Loading webhook subscriptions...
        </p>
      ) : webhooks.length === 0 ? (
        <div className="rounded-md border border-dashed border-slate-300 p-6 text-center text-sm text-slate-600">
          No webhook subscriptions registered yet. Add a Zapier, Make, or custom
          HTTPS endpoint above.
        </div>
      ) : (
        <ul
          className="divide-y divide-slate-200"
          aria-label="Registered webhook endpoints"
        >
          {webhooks.map((hook) => (
            <li key={hook.id} className="py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="break-all font-mono text-sm text-slate-900">
                  {hook.targetUrl}
                </span>
                <span
                  className={
                    hook.active
                      ? "rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800"
                      : "rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700"
                  }
                >
                  {hook.active ? "ACTIVE" : "PAUSED"}
                </span>
              </div>
              <p className="mt-1 text-xs text-slate-600">
                Events: {hook.events.join(", ")}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
