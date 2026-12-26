"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";

import React, { useRef, useState } from "react";

import type {
  BillingProvider,
  FirstLinkOnboardingResult,
} from "@/lib/usage-metering/types";

export interface ShareableDocument {
  id: string;
  name: string;
  fileSizeBytes: number;
}
export interface FirstLinkWizardProps {
  teamId: string;
  documents: ShareableDocument[];
  onCreated?: (result: FirstLinkOnboardingResult) => void;
  onUpgradeClick?: (provider: BillingProvider) => void;
}

export function FirstLinkWizard({
  teamId,
  documents,
  onCreated,
  onUpgradeClick,
}: FirstLinkWizardProps) {
  const router = useRouter();
  const [id, setId] = useState(documents[0]?.id ?? "");
  const doc = documents.find((row) => row.id === id);
  const [title, setTitle] = useState(doc?.name ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [limit, setLimit] = useState(false);
  const [result, setResult] = useState<FirstLinkOnboardingResult>();
  const key = useRef<string>();
  if (!documents.length)
    return (
      <p>
        <Link href="/documents" className="underline">
          Upload a document
        </Link>{" "}
        with a primary version up to 50 MB to create a tracked link.
      </p>
    );
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!doc || busy) return;
    setBusy(true);
    setError(undefined);
    setLimit(false);
    try {
      key.current ??= crypto.randomUUID();
      const response = await fetch(
        `/api/v2/teams/${encodeURIComponent(teamId)}/onboarding/first-link`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            documentId: doc.id,
            documentTitle: title.trim(),
            fileSizeBytes: doc.fileSizeBytes,
            fileName: doc.name,
            idempotencyKey: key.current,
          }),
        },
      );
      const data = await response.json();
      if (!response.ok) {
        setLimit(response.status === 402);
        setError(data.error?.message ?? "Could not create a link. Try again.");
        return;
      }
      setResult(data);
      onCreated?.(data);
      router.refresh();
    } catch {
      setError(
        "Could not confirm the link. Retry to recover the same request.",
      );
    } finally {
      setBusy(false);
    }
  }
  const reset = () => {
    key.current = undefined;
    setResult(undefined);
    setError(undefined);
    setLimit(false);
  };
  return (
    <form className="space-y-4 rounded border p-4" onSubmit={submit}>
      <h3 className="font-medium">Create a tracked link</h3>
      <label className="block">
        Uploaded document
        <select
          className="block w-full rounded border p-2"
          disabled={busy}
          value={id}
          onChange={(event) => {
            reset();
            setId(event.target.value);
            setTitle(
              documents.find((row) => row.id === event.target.value)?.name ??
                "",
            );
          }}
        >
          {documents.map((row) => (
            <option key={row.id} value={row.id}>
              {row.name}
            </option>
          ))}
        </select>
      </label>
      <label className="block">
        Link name
        <input
          className="block w-full rounded border p-2"
          disabled={busy}
          value={title}
          onChange={(event) => {
            reset();
            setTitle(event.target.value);
          }}
          maxLength={200}
          required
        />
      </label>
      <p className="text-sm">
        Viewers must enter their email address. Downloads are disabled.
      </p>
      {error && <p role="alert">{error}</p>}
      {limit &&
        onUpgradeClick &&
        (["RAZORPAY", "PADDLE", "LEMON_SQUEEZY"] as const).map((provider) => (
          <button
            type="button"
            key={provider}
            onClick={() => onUpgradeClick(provider)}
          >
            Upgrade via {provider}
          </button>
        ))}
      {result ? (
        <p role="status">
          <a href={result.shareUrl} className="break-all underline">
            {result.shareUrl}
          </a>
        </p>
      ) : (
        <button
          type="submit"
          className="rounded bg-slate-900 px-4 py-2 text-white"
          disabled={busy || !title.trim() || !doc}
        >
          {busy ? "Creating…" : "Create tracked link"}
        </button>
      )}
    </form>
  );
}
export default FirstLinkWizard;
