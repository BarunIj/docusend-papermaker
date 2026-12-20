"use client";

import React, { useCallback, useEffect, useState } from "react";

type FederationLinkStatus = "ACTIVE" | "SUSPENDED" | "REVOKED" | "DEGRADED";

interface FederationLinkItem {
  id: string;
  teamId: string;
  idempotencyKey: string;
  partnerOrgDomain: string;
  negotiatedCaps: string[];
  handshakeLatencyMs: number;
  status: FederationLinkStatus;
  version: number;
  auditChecksum: string;
  createdAt: string;
  updatedAt: string;
}

interface ApiListResponse {
  featureId: string;
  data: FederationLinkItem[];
  meta?: {
    count: number;
    degraded: boolean;
  };
  error?: {
    code: string;
    message: string;
  };
}

const API_BASE = "/api/v2/docusend_papermaker/federated-sharing";
const STATUS_OPTIONS: FederationLinkStatus[] = [
  "ACTIVE",
  "SUSPENDED",
  "REVOKED",
  "DEGRADED",
];

const STATUS_STYLES: Record<FederationLinkStatus, string> = {
  ACTIVE: "bg-emerald-100 text-emerald-800 border-emerald-200",
  SUSPENDED: "bg-amber-100 text-amber-800 border-amber-200",
  REVOKED: "bg-rose-100 text-rose-800 border-rose-200",
  DEGRADED: "bg-orange-100 text-orange-800 border-orange-200",
};

export function FederatedSharingPanel({ teamId }: { teamId: string }) {
  const [links, setLinks] = useState<FederationLinkItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [degradedBanner, setDegradedBanner] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [partnerOrgDomain, setPartnerOrgDomain] = useState("");
  const [partnerCapsInput, setPartnerCapsInput] = useState(
    "dataroom.share.read, marketplace.catalog.read",
  );
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [handshakeLatencyMs, setHandshakeLatencyMs] = useState("24");

  const loadLinks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        },
      );
      const body = (await response.json()) as ApiListResponse;
      if (!response.ok) {
        throw new Error(
          body.error?.message ?? `Failed to load links (${response.status}).`,
        );
      }
      const nextLinks = Array.isArray(body.data) ? body.data : [];
      setLinks(nextLinks);
      setDegradedBanner(
        Boolean(body.meta?.degraded) ||
          nextLinks.some((item) => item.status === "DEGRADED"),
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to load federation links.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadLinks();
  }, [loadLinks]);

  async function handleCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    setSuccessMessage(null);

    try {
      const partnerCaps = partnerCapsInput
        .split(",")
        .map((cap) => cap.trim().toLowerCase())
        .filter(Boolean);

      const latency = Number.parseInt(handshakeLatencyMs, 10);
      const key =
        idempotencyKey.trim() ||
        `fed-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

      const response = await fetch(API_BASE, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          teamId,
          idempotencyKey: key,
          partnerOrgDomain: partnerOrgDomain.trim(),
          partnerCaps,
          handshakeLatencyMs: Number.isNaN(latency) ? 24 : latency,
        }),
      });

      const body = (await response.json()) as {
        data?: FederationLinkItem;
        meta?: { deduplicated?: boolean; handshake?: { slaMet?: boolean } };
        error?: { message?: string };
      };

      if (!response.ok) {
        throw new Error(
          body.error?.message ??
            `Failed to create federation link (${response.status}).`,
        );
      }

      const slaNote =
        body.meta?.handshake?.slaMet === false
          ? " (degraded: handshake latency exceeded 50ms SLA)"
          : "";
      setSuccessMessage(
        body.meta?.deduplicated
          ? `Returned existing link for idempotency key "${key}".`
          : `Federation link created for ${partnerOrgDomain.trim()}${slaNote}.`,
      );
      setPartnerOrgDomain("");
      setIdempotencyKey("");
      await loadLinks();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create link.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleStatusChange(
    link: FederationLinkItem,
    nextStatus: FederationLinkStatus,
  ) {
    if (link.status === nextStatus) return;
    setBusyId(link.id);
    setError(null);
    setSuccessMessage(null);

    try {
      const response = await fetch(API_BASE, {
        method: "PATCH",
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          id: link.id,
          teamId,
          expectedVersion: link.version,
          status: nextStatus,
        }),
      });

      const body = (await response.json()) as {
        error?: { message?: string };
      };

      if (!response.ok) {
        throw new Error(
          body.error?.message ??
            `Failed to update status (${response.status}).`,
        );
      }

      setSuccessMessage(
        `Updated ${link.partnerOrgDomain} status to ${nextStatus}.`,
      );
      await loadLinks();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to update link status.",
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(link: FederationLinkItem) {
    setBusyId(link.id);
    setError(null);
    setSuccessMessage(null);

    try {
      const response = await fetch(
        `${API_BASE}?id=${encodeURIComponent(link.id)}&teamId=${encodeURIComponent(teamId)}`,
        {
          method: "DELETE",
          credentials: "same-origin",
          cache: "no-store",
        },
      );

      const body = (await response.json()) as {
        error?: { message?: string };
      };

      if (!response.ok) {
        throw new Error(
          body.error?.message ??
            `Failed to delete federation link (${response.status}).`,
        );
      }

      setSuccessMessage(`Deleted federation link ${link.partnerOrgDomain}.`);
      await loadLinks();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete link.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section
      className="space-y-6 rounded-lg border border-slate-200 bg-white p-6 shadow-sm"
      data-feature-id="R35-F37"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Cross-Org Federated Sharing &amp; Data Marketplace
          </h2>
          <p className="text-sm text-slate-600">
            Manage authenticated partner federation links with &lt;50ms
            capability handshake SLA and HMAC-SHA256 audit integrity.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadLinks()}
          disabled={loading}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Refresh
        </button>
      </div>

      {degradedBanner && (
        <div
          role="alert"
          className="rounded-md border border-orange-300 bg-orange-50 px-4 py-3 text-sm text-orange-900"
        >
          Degraded state detected: one or more federation links breached the
          50ms handshake SLA or are marked degraded.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-md border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-800"
        >
          {error}
        </div>
      )}

      {successMessage && (
        <div
          role="status"
          className="rounded-md border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
        >
          {successMessage}
        </div>
      )}

      <form
        onSubmit={handleCreate}
        className="grid gap-4 rounded-md border border-slate-200 bg-slate-50 p-4 md:grid-cols-2"
      >
        <div className="space-y-1">
          <label
            htmlFor="f37-partner-domain"
            className="text-xs font-medium uppercase tracking-wide text-slate-600"
          >
            Partner Org Domain
          </label>
          <input
            id="f37-partner-domain"
            type="text"
            required
            placeholder="partner.example.com"
            value={partnerOrgDomain}
            onChange={(e) => setPartnerOrgDomain(e.target.value)}
            className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
          />
        </div>

        <div className="space-y-1">
          <label
            htmlFor="f37-idempotency-key"
            className="text-xs font-medium uppercase tracking-wide text-slate-600"
          >
            Idempotency Key (optional)
          </label>
          <input
            id="f37-idempotency-key"
            type="text"
            placeholder="auto-generated if omitted"
            value={idempotencyKey}
            onChange={(e) => setIdempotencyKey(e.target.value)}
            className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
          />
        </div>

        <div className="space-y-1">
          <label
            htmlFor="f37-partner-caps"
            className="text-xs font-medium uppercase tracking-wide text-slate-600"
          >
            Partner Capabilities (comma-separated)
          </label>
          <input
            id="f37-partner-caps"
            type="text"
            required
            value={partnerCapsInput}
            onChange={(e) => setPartnerCapsInput(e.target.value)}
            className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
          />
        </div>

        <div className="space-y-1">
          <label
            htmlFor="f37-latency-ms"
            className="text-xs font-medium uppercase tracking-wide text-slate-600"
          >
            Handshake Latency (ms)
          </label>
          <input
            id="f37-latency-ms"
            type="number"
            min={0}
            max={10000}
            value={handshakeLatencyMs}
            onChange={(e) => setHandshakeLatencyMs(e.target.value)}
            className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
          />
        </div>

        <div className="md:col-span-2">
          <button
            type="submit"
            disabled={submitting}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? "Negotiating..." : "Create Federation Link"}
          </button>
        </div>
      </form>

      {loading ? (
        <div className="rounded-md border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">
          Loading federation links...
        </div>
      ) : links.length === 0 ? (
        <div className="rounded-md border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">
          No federated sharing links configured for this team yet.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2">Partner Domain</th>
                <th className="px-4 py-2">Capabilities</th>
                <th className="px-4 py-2">Latency</th>
                <th className="px-4 py-2">Status</th>
                <th className="px-4 py-2">Version</th>
                <th className="px-4 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 bg-white">
              {links.map((link) => (
                <tr key={link.id}>
                  <td className="px-4 py-3 font-medium text-slate-900">
                    <div>{link.partnerOrgDomain}</div>
                    <div className="font-mono text-xs text-slate-400">
                      {link.idempotencyKey}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap gap-1">
                      {link.negotiatedCaps.map((cap) => (
                        <span
                          key={cap}
                          className="rounded bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-700"
                        >
                          {cap}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={
                        link.handshakeLatencyMs < 50
                          ? "text-emerald-700"
                          : "font-semibold text-orange-700"
                      }
                    >
                      {link.handshakeLatencyMs}ms
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-medium ${STATUS_STYLES[link.status]}`}
                    >
                      {link.status}
                    </span>
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-600">
                    v{link.version}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex items-center gap-2">
                      <select
                        aria-label={`Status for ${link.partnerOrgDomain}`}
                        value={link.status}
                        disabled={busyId === link.id}
                        onChange={(e) =>
                          void handleStatusChange(
                            link,
                            e.target.value as FederationLinkStatus,
                          )
                        }
                        className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                      >
                        {STATUS_OPTIONS.map((option) => (
                          <option key={option} value={option}>
                            {option}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={busyId === link.id}
                        onClick={() => void handleDelete(link)}
                        className="rounded border border-rose-200 px-2 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50"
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
      )}
    </section>
  );
}
