"use client";

import React, { useCallback, useEffect, useState } from "react";

export interface AgencyPortalConfigView {
  id: string;
  teamId: string;
  agencyName: string;
  customDomain: string | null;
  domainVerified: boolean;
  verificationToken: string;
  hidePoweredBy: boolean;
  logoUrl: string | null;
  primaryColor: string;
  customSenderDomain: string | null;
  senderVerified: boolean;
  version: number;
}

export interface AgencyPortalSettingsProps {
  teamId: string;
  initialConfig?: AgencyPortalConfigView | null;
  onConfigSaved?: (config: AgencyPortalConfigView) => void;
}

interface ApiErrorPayload {
  error?: {
    code?: string;
    message?: string;
  };
}

export function AgencyPortalSettings({
  teamId,
  initialConfig,
  onConfigSaved,
}: AgencyPortalSettingsProps): React.ReactElement {
  const [config, setConfig] = useState<AgencyPortalConfigView | null>(
    initialConfig ?? null,
  );
  const [loading, setLoading] = useState<boolean>(initialConfig === undefined);
  const [saving, setSaving] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const [agencyName, setAgencyName] = useState<string>(
    initialConfig?.agencyName ?? "",
  );
  const [customDomain, setCustomDomain] = useState<string>(
    initialConfig?.customDomain ?? "",
  );
  const [customSenderDomain, setCustomSenderDomain] = useState<string>(
    initialConfig?.customSenderDomain ?? "",
  );
  const [logoUrl, setLogoUrl] = useState<string>(initialConfig?.logoUrl ?? "");
  const [primaryColor, setPrimaryColor] = useState<string>(
    initialConfig?.primaryColor ?? "#111827",
  );
  const [hidePoweredBy, setHidePoweredBy] = useState<boolean>(
    initialConfig?.hidePoweredBy ?? false,
  );

  const hydrateForm = useCallback((next: AgencyPortalConfigView | null) => {
    setConfig(next);
    setAgencyName(next?.agencyName ?? "");
    setCustomDomain(next?.customDomain ?? "");
    setCustomSenderDomain(next?.customSenderDomain ?? "");
    setLogoUrl(next?.logoUrl ?? "");
    setPrimaryColor(next?.primaryColor ?? "#111827");
    setHidePoweredBy(next?.hidePoweredBy ?? false);
  }, []);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const response = await fetch(
        `/api/v2/teams/${encodeURIComponent(teamId)}/agency-portal`,
        {
          method: "GET",
          headers: { accept: "application/json" },
        },
      );
      const data = (await response.json()) as {
        config?: AgencyPortalConfigView | null;
      } & ApiErrorPayload;

      if (!response.ok) {
        throw new Error(
          data.error?.message || "Failed to load agency portal settings.",
        );
      }

      hydrateForm(data.config ?? null);
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Unable to load agency portal settings.",
      );
    } finally {
      setLoading(false);
    }
  }, [hydrateForm, teamId]);

  useEffect(() => {
    if (initialConfig === undefined) {
      void loadConfig();
    }
  }, [initialConfig, loadConfig]);

  const handleSubmit = async (
    event: React.FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    setSaving(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const response = await fetch(
        `/api/v2/teams/${encodeURIComponent(teamId)}/agency-portal`,
        {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify({
            agencyName,
            customDomain: customDomain.trim().length > 0 ? customDomain : null,
            customSenderDomain:
              customSenderDomain.trim().length > 0 ? customSenderDomain : null,
            logoUrl: logoUrl.trim().length > 0 ? logoUrl : null,
            primaryColor,
            hidePoweredBy,
            expectedVersion: config ? config.version : 0,
          }),
        },
      );

      const data = (await response.json()) as {
        config?: AgencyPortalConfigView;
      } & ApiErrorPayload;

      if (!response.ok || !data.config) {
        throw new Error(
          data.error?.message || "Failed to save agency portal settings.",
        );
      }

      hydrateForm(data.config);
      setSuccessMessage("Agency portal settings saved.");
      if (onConfigSaved) {
        onConfigSaved(data.config);
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Unable to save agency portal settings.",
      );
    } finally {
      setSaving(false);
    }
  };

  async function verifyDomain() {
    setSaving(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const result = await fetch(
        `/api/v2/teams/${encodeURIComponent(teamId)}/agency-portal`,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "verify-domain" }),
        },
      );
      const data = await result.json();
      if (!result.ok || !data.verified)
        throw new Error(
          data.error?.message ?? "TXT record not found. Check DNS and retry.",
        );
      hydrateForm(data.config);
      setSuccessMessage("Domain verified.");
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Domain verification failed.",
      );
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <section
        aria-busy="true"
        aria-label="Agency portal settings"
        className="rounded-lg border border-gray-200 bg-white p-6"
      >
        <p role="status" className="text-sm text-gray-600">
          Loading white-label agency portal settings...
        </p>
      </section>
    );
  }

  return (
    <section
      aria-label="Agency portal settings"
      className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm"
    >
      <header className="mb-6">
        <h2 className="text-lg font-semibold text-gray-900">
          White-Label Agency Portal
        </h2>
        <p className="mt-1 text-sm text-gray-600">
          Configure custom branding, domain verification, and client portal
          defaults.
        </p>
      </header>

      {errorMessage ? (
        <div
          role="alert"
          className="mb-4 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800"
        >
          <p>{errorMessage}</p>
          <button
            type="button"
            onClick={() => void loadConfig()}
            className="mt-2 text-xs font-medium underline"
          >
            Reload latest settings
          </button>
        </div>
      ) : null}

      {successMessage ? (
        <div
          role="status"
          aria-live="polite"
          className="mb-4 rounded-md border border-green-200 bg-green-50 p-3 text-sm text-green-800"
        >
          {successMessage}
        </div>
      ) : null}

      {!config ? (
        <div
          role="status"
          className="mb-4 rounded-md border border-dashed border-gray-300 bg-gray-50 p-3 text-sm text-gray-700"
        >
          No agency portal configuration has been created yet. Complete the form
          below to enable white-label portal mode.
        </div>
      ) : null}

      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        <div>
          <label
            htmlFor="agency-name"
            className="block text-sm font-medium text-gray-800"
          >
            Agency Name
          </label>
          <input
            id="agency-name"
            name="agencyName"
            type="text"
            required
            maxLength={120}
            value={agencyName}
            onChange={(e) => setAgencyName(e.target.value)}
            placeholder="Acme Advisory Group"
            className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
          />
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="custom-domain"
              className="block text-sm font-medium text-gray-800"
            >
              Custom Portal Domain
            </label>
            <input
              id="custom-domain"
              name="customDomain"
              type="text"
              value={customDomain}
              onChange={(e) => setCustomDomain(e.target.value)}
              placeholder="portal.acmeagency.com"
              className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label
              htmlFor="custom-sender-domain"
              className="block text-sm font-medium text-gray-800"
            >
              Custom Email Sender Domain
            </label>
            <input
              id="custom-sender-domain"
              name="customSenderDomain"
              type="text"
              value={customSenderDomain}
              onChange={(e) => setCustomSenderDomain(e.target.value)}
              placeholder="mail.acmeagency.com"
              className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="agency-logo-url"
              className="block text-sm font-medium text-gray-800"
            >
              Logo URL (HTTPS)
            </label>
            <input
              id="agency-logo-url"
              name="logoUrl"
              type="url"
              value={logoUrl}
              onChange={(e) => setLogoUrl(e.target.value)}
              placeholder="https://cdn.acmeagency.com/logo.svg"
              className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label
              htmlFor="agency-primary-color"
              className="block text-sm font-medium text-gray-800"
            >
              Primary Brand Color
            </label>
            <input
              id="agency-primary-color"
              name="primaryColor"
              type="text"
              value={primaryColor}
              onChange={(e) => setPrimaryColor(e.target.value)}
              placeholder="#111827"
              className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
            />
          </div>
        </div>

        <div className="flex items-center gap-2 pt-1">
          <input
            id="hide-powered-by"
            name="hidePoweredBy"
            type="checkbox"
            checked={hidePoweredBy}
            onChange={(e) => setHidePoweredBy(e.target.checked)}
            className="h-4 w-4 rounded border-gray-300"
          />
          <label
            htmlFor="hide-powered-by"
            className="text-sm font-medium text-gray-800"
          >
            Hide platform attribution (white-label mode)
          </label>
        </div>

        {config && config.customDomain ? (
          <div className="rounded-md border border-gray-200 bg-gray-50 p-3 text-xs text-gray-700">
            <p className="font-medium text-gray-900">
              DNS Verification Status:{" "}
              <span>
                {config.domainVerified ? "Verified" : "Pending TXT record"}
              </span>
            </p>
            <p className="mt-1 break-all font-mono">
              TXT Value:{" "}
              <span className="break-all">{config.verificationToken}</span>
              <button
                type="button"
                disabled={saving}
                onClick={() => void verifyDomain()}
                className="ml-2 underline"
              >
                Check DNS
              </button>
            </p>
          </div>
        ) : null}

        <div className="pt-2">
          <button
            type="submit"
            disabled={saving}
            className="rounded-md bg-gray-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
          >
            {saving ? "Saving..." : "Save Agency Portal Settings"}
          </button>
        </div>
      </form>
    </section>
  );
}

export default AgencyPortalSettings;
