"use client";

import React, { useCallback, useEffect, useState } from "react";

export interface WhiteLabelDomainCertView {
  id: string;
  domainId: string;
  teamId: string;
  fingerprintSha256: string;
  issuer: string;
  expiresAt: string;
  createdAt: string;
}

export interface WhiteLabelDomainView {
  id: string;
  teamId: string;
  idempotencyKey: string;
  hostname: string;
  verificationToken: string;
  dnsVerified: boolean;
  tlsStatus: string;
  isolateMemoryMb: number;
  isolateCpuMs: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
  certificates: WhiteLabelDomainCertView[];
}

export interface WhiteLabelDomainsPanelProps {
  teamId: string;
}

const API_BASE = "/api/v2/docusend_papermaker/white-label-domains";

function statusBadgeClass(status: string): string {
  switch (status) {
    case "ACTIVE":
      return "bg-emerald-100 text-emerald-800 border-emerald-200";
    case "DNS_VERIFIED":
    case "TLS_PROVISIONING":
      return "bg-sky-100 text-sky-800 border-sky-200";
    case "SUSPENDED":
      return "bg-amber-100 text-amber-800 border-amber-200";
    case "REVOKED":
      return "bg-rose-100 text-rose-800 border-rose-200";
    default:
      return "bg-slate-100 text-slate-800 border-slate-200";
  }
}

export function WhiteLabelDomainsPanel({
  teamId,
}: WhiteLabelDomainsPanelProps) {
  const [domains, setDomains] = useState<WhiteLabelDomainView[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [hostname, setHostname] = useState<string>("");
  const [isolateMemoryMb, setIsolateMemoryMb] = useState<number>(128);
  const [isolateCpuMs, setIsolateCpuMs] = useState<number>(50);
  const [brandTitle, setBrandTitle] = useState<string>("");

  const [dnsInputs, setDnsInputs] = useState<Record<string, string>>({});
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editMemoryMb, setEditMemoryMb] = useState<number>(128);
  const [editCpuMs, setEditCpuMs] = useState<number>(50);

  const loadDomains = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          headers: { accept: "application/json" },
        },
      );
      const data = (await res.json()) as {
        domains?: WhiteLabelDomainView[];
        error?: { message?: string };
      };
      if (!res.ok) {
        throw new Error(data.error?.message ?? "Failed to load domains.");
      }
      setDomains(data.domains ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load domains.");
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadDomains();
  }, [loadDomains]);

  const handleCreate = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const idempotencyKey = `ui-${teamId}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const res = await fetch(API_BASE, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": idempotencyKey,
        },
        body: JSON.stringify({
          teamId,
          hostname: hostname.trim(),
          isolateMemoryMb: Number(isolateMemoryMb),
          isolateCpuMs: Number(isolateCpuMs),
          payloadJson: brandTitle.trim()
            ? { brandTitle: brandTitle.trim() }
            : {},
        }),
      });
      const data = (await res.json()) as {
        domain?: WhiteLabelDomainView;
        error?: { message?: string };
      };
      if (!res.ok) {
        throw new Error(data.error?.message ?? "Failed to register domain.");
      }
      setHostname("");
      setBrandTitle("");
      setIsolateMemoryMb(128);
      setIsolateCpuMs(50);
      setNotice(
        `Registered ${data.domain?.hostname ?? "domain"}. Add the TXT record below to verify DNS ownership.`,
      );
      await loadDomains();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to register domain.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyDns = async (domain: WhiteLabelDomainView) => {
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const dnsTxtValue =
        dnsInputs[domain.id]?.trim() || domain.verificationToken;
      const res = await fetch(API_BASE, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          id: domain.id,
          version: domain.version,
          action: "VERIFY_DNS",
          dnsTxtValue,
        }),
      });
      const data = (await res.json()) as { error?: { message?: string } };
      if (!res.ok) {
        throw new Error(data.error?.message ?? "DNS verification failed.");
      }
      setNotice(`DNS verified for ${domain.hostname}. Ready to provision TLS.`);
      await loadDomains();
    } catch (err) {
      setError(err instanceof Error ? err.message : "DNS verification failed.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleProvisionTls = async (domain: WhiteLabelDomainView) => {
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(API_BASE, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          id: domain.id,
          version: domain.version,
          action: "PROVISION_TLS",
        }),
      });
      const data = (await res.json()) as { error?: { message?: string } };
      if (!res.ok) {
        throw new Error(data.error?.message ?? "TLS provisioning failed.");
      }
      setNotice(`TLS certificate provisioned for ${domain.hostname}.`);
      await loadDomains();
    } catch (err) {
      setError(err instanceof Error ? err.message : "TLS provisioning failed.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleStatus = async (domain: WhiteLabelDomainView) => {
    setSubmitting(true);
    setError(null);
    setNotice(null);
    const action = domain.status === "SUSPENDED" ? "ACTIVATE" : "SUSPEND";
    try {
      const res = await fetch(API_BASE, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          id: domain.id,
          version: domain.version,
          action,
        }),
      });
      const data = (await res.json()) as { error?: { message?: string } };
      if (!res.ok) {
        throw new Error(data.error?.message ?? "Status update failed.");
      }
      setNotice(`Updated ${domain.hostname} (${action}).`);
      await loadDomains();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Status update failed.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveQuotas = async (domain: WhiteLabelDomainView) => {
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(API_BASE, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          id: domain.id,
          version: domain.version,
          action: "UPDATE_CONFIG",
          isolateMemoryMb: Number(editMemoryMb),
          isolateCpuMs: Number(editCpuMs),
        }),
      });
      const data = (await res.json()) as { error?: { message?: string } };
      if (!res.ok) {
        throw new Error(data.error?.message ?? "Quota update failed.");
      }
      setEditingId(null);
      setNotice(`Updated isolate quotas for ${domain.hostname}.`);
      await loadDomains();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Quota update failed.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (domain: WhiteLabelDomainView) => {
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(domain.id)}&version=${domain.version}`,
        {
          method: "DELETE",
          headers: { accept: "application/json" },
        },
      );
      const data = (await res.json()) as { error?: { message?: string } };
      if (!res.ok) {
        throw new Error(data.error?.message ?? "Failed to delete domain.");
      }
      setNotice(`Removed ${domain.hostname} and its TLS certificates.`);
      await loadDomains();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete domain.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section
      aria-label="Custom White-Label Deal-Room Domains"
      className="space-y-6 rounded-xl border border-slate-200 bg-white p-6 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            White-Label Deal-Room Domains
          </h2>
          <p className="text-sm text-slate-600">
            Bind verified custom FQDNs, isolate resource quotas, and TLS
            certificates for team <span className="font-mono">{teamId}</span>.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadDomains()}
          disabled={loading || submitting}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Refresh
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-md border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-800"
        >
          {error}
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800"
        >
          {notice}
        </div>
      )}

      <form
        onSubmit={(e) => void handleCreate(e)}
        className="grid grid-cols-1 gap-4 rounded-lg border border-slate-200 bg-slate-50 p-4 md:grid-cols-4"
      >
        <div className="md:col-span-2">
          <label
            htmlFor="f08-hostname"
            className="block text-xs font-medium text-slate-700"
          >
            Custom Hostname (FQDN)
          </label>
          <input
            id="f08-hostname"
            type="text"
            required
            placeholder="deals.acme-capital.com"
            value={hostname}
            onChange={(e) => setHostname(e.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-slate-500 focus:outline-none"
          />
        </div>

        <div>
          <label
            htmlFor="f08-memory"
            className="block text-xs font-medium text-slate-700"
          >
            Isolate Memory (MB)
          </label>
          <input
            id="f08-memory"
            type="number"
            min={32}
            max={512}
            value={isolateMemoryMb}
            onChange={(e) => setIsolateMemoryMb(Number(e.target.value))}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
          />
        </div>

        <div>
          <label
            htmlFor="f08-cpu"
            className="block text-xs font-medium text-slate-700"
          >
            Isolate CPU (ms)
          </label>
          <input
            id="f08-cpu"
            type="number"
            min={10}
            max={250}
            value={isolateCpuMs}
            onChange={(e) => setIsolateCpuMs(Number(e.target.value))}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
          />
        </div>

        <div className="md:col-span-3">
          <label
            htmlFor="f08-brand"
            className="block text-xs font-medium text-slate-700"
          >
            Deal-Room Brand Title (optional)
          </label>
          <input
            id="f08-brand"
            type="text"
            placeholder="Acme Capital Investor Portal"
            value={brandTitle}
            onChange={(e) => setBrandTitle(e.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
          />
        </div>

        <div className="flex items-end">
          <button
            type="submit"
            disabled={submitting || !hostname.trim()}
            className="w-full rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? "Saving..." : "Add Domain"}
          </button>
        </div>
      </form>

      {loading ? (
        <p className="text-sm text-slate-500">Loading white-label domains...</p>
      ) : domains.length === 0 ? (
        <p className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">
          No custom white-label domains configured yet.
        </p>
      ) : (
        <div className="space-y-4">
          {domains.map((domain) => {
            const isEditing = editingId === domain.id;
            return (
              <div
                key={domain.id}
                className="space-y-3 rounded-lg border border-slate-200 p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-semibold text-slate-900">
                      {domain.hostname}
                    </span>
                    <span
                      className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${statusBadgeClass(domain.status)}`}
                    >
                      {domain.status}
                    </span>
                    <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs text-slate-600">
                      TLS: {domain.tlsStatus}
                    </span>
                    <span className="text-xs text-slate-500">
                      v{domain.version}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {!domain.dnsVerified && (
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => void handleVerifyDns(domain)}
                        className="rounded-md bg-sky-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-sky-700 disabled:opacity-50"
                      >
                        Verify DNS
                      </button>
                    )}
                    {domain.dnsVerified && domain.tlsStatus !== "ACTIVE" && (
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => void handleProvisionTls(domain)}
                        className="rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                      >
                        Provision TLS
                      </button>
                    )}
                    {domain.dnsVerified && (
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => void handleToggleStatus(domain)}
                        className="rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                      >
                        {domain.status === "SUSPENDED" ? "Activate" : "Suspend"}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => {
                        if (isEditing) {
                          setEditingId(null);
                        } else {
                          setEditingId(domain.id);
                          setEditMemoryMb(domain.isolateMemoryMb);
                          setEditCpuMs(domain.isolateCpuMs);
                        }
                      }}
                      className="rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                      {isEditing ? "Cancel" : "Edit Quotas"}
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleDelete(domain)}
                      className="rounded-md border border-rose-300 px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                    >
                      Delete
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-2 text-xs text-slate-600 md:grid-cols-3">
                  <div>
                    <span className="font-medium text-slate-700">
                      Isolate Quotas:
                    </span>{" "}
                    {domain.isolateMemoryMb} MB RAM / {domain.isolateCpuMs} ms
                    CPU
                  </div>
                  <div className="md:col-span-2">
                    <span className="font-medium text-slate-700">
                      DNS TXT Record:
                    </span>{" "}
                    <code className="break-all rounded bg-slate-100 px-1.5 py-0.5 text-[11px]">
                      {domain.verificationToken}
                    </code>
                  </div>
                </div>

                {!domain.dnsVerified && (
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      placeholder="Paste observed DNS TXT record value (optional)"
                      value={dnsInputs[domain.id] ?? ""}
                      onChange={(e) =>
                        setDnsInputs((prev) => ({
                          ...prev,
                          [domain.id]: e.target.value,
                        }))
                      }
                      className="flex-1 rounded-md border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
                    />
                  </div>
                )}

                {isEditing && (
                  <div className="flex flex-wrap items-end gap-3 rounded-md bg-slate-50 p-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700">
                        Memory (MB)
                      </label>
                      <input
                        type="number"
                        min={32}
                        max={512}
                        value={editMemoryMb}
                        onChange={(e) =>
                          setEditMemoryMb(Number(e.target.value))
                        }
                        className="mt-1 w-28 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700">
                        CPU (ms)
                      </label>
                      <input
                        type="number"
                        min={10}
                        max={250}
                        value={editCpuMs}
                        onChange={(e) => setEditCpuMs(Number(e.target.value))}
                        className="mt-1 w-28 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleSaveQuotas(domain)}
                      className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                    >
                      Save Quotas
                    </button>
                  </div>
                )}

                {domain.certificates.length > 0 && (
                  <div className="rounded-md bg-slate-50 p-2.5 text-xs text-slate-600">
                    <div className="font-medium text-slate-700">
                      Certificates ({domain.certificates.length})
                    </div>
                    <ul className="mt-1 space-y-1">
                      {domain.certificates.map((cert) => (
                        <li key={cert.id} className="font-mono text-[11px]">
                          {cert.issuer} · sha256:
                          {cert.fingerprintSha256.slice(0, 16)}… · expires{" "}
                          {new Date(cert.expiresAt).toLocaleDateString()}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

export default WhiteLabelDomainsPanel;
