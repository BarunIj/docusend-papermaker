"use client";

import React, { useCallback, useEffect, useState } from "react";

interface BriefcaseItem {
  id: string;
  documentId: string;
  recipientUserId: string;
  title: string;
  status: string;
  cipherAlgorithm: string;
  leaseExpiresAt: string;
  version: number;
  wipedAt: string | null;
}

export function OfflineBriefcasePanel({ teamId }: { teamId: string }) {
  const [bundles, setBundles] = useState<BriefcaseItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [degraded, setDegraded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [documentId, setDocumentId] = useState("");
  const [recipientUserId, setRecipientUserId] = useState("");
  const [plaintextContent, setPlaintextContent] = useState("");
  const [execBriefSummary, setExecBriefSummary] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const loadBundles = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/v2/docusend_papermaker/offline-briefcase?teamId=${encodeURIComponent(teamId)}`,
        { cache: "no-store" },
      );
      if (res.status === 503) {
        setDegraded(true);
        setError("Service is temporarily degraded for this tenant.");
        return;
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Request failed (${res.status})`);
      }
      const data = await res.json();
      setBundles(Array.isArray(data.bundles) ? data.bundles : []);
      setDegraded(Boolean(data.degraded));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load briefcases.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadBundles();
  }, [loadBundles]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/v2/docusend_papermaker/offline-briefcase?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            title,
            documentId,
            recipientUserId,
            plaintextContent,
            execBriefSummary,
            leaseTtlSeconds: 86400,
          }),
        },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Create failed (${res.status})`);
      }
      setTitle("");
      setDocumentId("");
      setRecipientUserId("");
      setPlaintextContent("");
      setExecBriefSummary("");
      await loadBundles();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to provision briefcase.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleRemoteWipe = async (item: BriefcaseItem) => {
    setError(null);
    try {
      const res = await fetch(
        `/api/v2/docusend_papermaker/offline-briefcase?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            id: item.id,
            expectedVersion: item.version,
            action: "REMOTE_WIPE",
            reason: "Admin initiated remote expiry wipe",
          }),
        },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Wipe failed (${res.status})`);
      }
      await loadBundles();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to wipe briefcase.",
      );
    }
  };

  return (
    <section
      aria-label="R35-F70 Mobile-First Reader & Offline Encrypted Briefcase"
      className="rounded-lg border p-4 space-y-4"
    >
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold">
            R35-F70 · Offline Encrypted Briefcase
          </h2>
          <p className="text-sm text-gray-500">
            AES-256-GCM time-bombed bundles with signed server-lease TTL and
            remote wipe.
          </p>
        </div>
        {degraded && (
          <span
            role="status"
            className="rounded bg-amber-100 px-2 py-1 text-xs font-medium text-amber-800"
          >
            Degraded Mode
          </span>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-700"
        >
          {error}
        </div>
      )}

      <form
        onSubmit={handleCreate}
        className="grid grid-cols-1 gap-2 sm:grid-cols-2"
      >
        <input
          aria-label="Briefcase Title"
          placeholder="Briefcase title (e.g. Series B Board Deck)"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          required
          className="rounded border px-3 py-2 text-sm"
        />
        <input
          aria-label="Document ID"
          placeholder="Document ID"
          value={documentId}
          onChange={(e) => setDocumentId(e.target.value)}
          required
          className="rounded border px-3 py-2 text-sm"
        />
        <input
          aria-label="Recipient User ID"
          placeholder="Recipient User ID"
          value={recipientUserId}
          onChange={(e) => setRecipientUserId(e.target.value)}
          required
          className="rounded border px-3 py-2 text-sm"
        />
        <input
          aria-label="Executive Brief Summary"
          placeholder="R38 pre-cached executive brief"
          value={execBriefSummary}
          onChange={(e) => setExecBriefSummary(e.target.value)}
          required
          className="rounded border px-3 py-2 text-sm"
        />
        <textarea
          aria-label="Offline Payload Content"
          placeholder="Confidential deck payload to encrypt with AES-256-GCM"
          value={plaintextContent}
          onChange={(e) => setPlaintextContent(e.target.value)}
          required
          className="rounded border px-3 py-2 text-sm sm:col-span-2"
        />
        <button
          type="submit"
          disabled={submitting}
          className="rounded bg-black px-4 py-2 text-sm font-medium text-white disabled:opacity-50 sm:col-span-2"
        >
          {submitting
            ? "Encrypting & Provisioning..."
            : "Provision Encrypted Briefcase"}
        </button>
      </form>

      {loading ? (
        <p className="text-sm text-gray-500">Loading encrypted briefcases...</p>
      ) : bundles.length === 0 ? (
        <p className="text-sm text-gray-500">
          No offline briefcases provisioned yet.
        </p>
      ) : (
        <ul className="divide-y rounded border">
          {bundles.map((b) => (
            <li
              key={b.id}
              className="flex items-center justify-between p-3 text-sm"
            >
              <div>
                <p className="font-medium">{b.title}</p>
                <p className="text-xs text-gray-500">
                  {b.cipherAlgorithm} · Status: {b.status} · Lease until{" "}
                  {new Date(b.leaseExpiresAt).toLocaleString()} · v{b.version}
                </p>
              </div>
              {b.status === "ACTIVE" && (
                <button
                  type="button"
                  onClick={() => handleRemoteWipe(b)}
                  className="rounded border border-red-400 px-2 py-1 text-xs font-medium text-red-700"
                >
                  Remote Wipe
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
