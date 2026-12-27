"use client";

import React, { useState } from "react";

import type { DealPackageOption, DealRoomRecord } from "@/lib/deal-room/types";

export interface DealRoomBuilderProps {
  teamId: string;
  onCreated?: (room: DealRoomRecord) => void;
}

export function DealRoomBuilder({ teamId, onCreated }: DealRoomBuilderProps) {
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [calComBookingUrl, setCalComBookingUrl] = useState("");
  const [documensoTemplateId, setDocumensoTemplateId] = useState("");
  const [packages, setPackages] = useState<DealPackageOption[]>([
    {
      id: "starter",
      name: "Starter Sprint",
      description: "2-week implementation package",
      priceCents: 250000,
      depositPercent: 50,
      deliverables: ["Discovery workshop", "Production deployment"],
    },
  ]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdSlug, setCreatedSlug] = useState<string | null>(null);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    setCreatedSlug(null);
    try {
      const res = await fetch(
        `/api/v2/teams/${encodeURIComponent(teamId)}/deal-rooms`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            title,
            slug,
            currency: "USD",
            documensoTemplateId: documensoTemplateId || null,
            calComBookingUrl: calComBookingUrl || null,
            packages,
          }),
        },
      );
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Unable to create deal room.");
        return;
      }
      setCreatedSlug(data.dealRoom.slug);
      onCreated?.(data.dealRoom);
    } catch {
      setError("Network error while creating deal room.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section
      aria-label="Proposal-to-Payment Deal Room Builder"
      className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm"
    >
      <h2 className="text-lg font-semibold text-slate-900">
        Create Proposal-to-Payment Deal Room
      </h2>
      <form onSubmit={handleSubmit} className="mt-4 space-y-4">
        <div>
          <label
            htmlFor="dr-title"
            className="block text-sm font-medium text-slate-700"
          >
            Proposal Title
          </label>
          <input
            id="dr-title"
            type="text"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Q1 Brand & Web Retainer"
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
        <div>
          <label
            htmlFor="dr-slug"
            className="block text-sm font-medium text-slate-700"
          >
            Deal Room Slug
          </label>
          <input
            id="dr-slug"
            type="text"
            required
            value={slug}
            onChange={(e) => setSlug(e.target.value)}
            placeholder="acme-q1-retainer"
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="dr-documenso"
              className="block text-sm font-medium text-slate-700"
            >
              Documenso Template ID
            </label>
            <input
              id="dr-documenso"
              type="text"
              value={documensoTemplateId}
              onChange={(e) => setDocumensoTemplateId(e.target.value)}
              placeholder="tpl_msa_2026"
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label
              htmlFor="dr-cal"
              className="block text-sm font-medium text-slate-700"
            >
              Cal.com Kickoff URL (HTTPS)
            </label>
            <input
              id="dr-cal"
              type="url"
              value={calComBookingUrl}
              onChange={(e) => setCalComBookingUrl(e.target.value)}
              placeholder="https://cal.com/studio/kickoff"
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
        </div>
        <div>
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-slate-700">
              Pricing Packages ({packages.length})
            </span>
            <button
              type="button"
              onClick={() =>
                setPackages((prev) => [
                  ...prev,
                  {
                    id: `tier-${prev.length + 1}`,
                    name: `Growth Package ${prev.length + 1}`,
                    description: "Expanded scope",
                    priceCents: 500000,
                    depositPercent: 50,
                    deliverables: ["Full delivery"],
                  },
                ])
              }
              className="text-xs font-medium text-indigo-600 hover:underline"
            >
              + Add package
            </button>
          </div>
          <ul className="mt-2 space-y-2">
            {packages.map((pkg) => (
              <li
                key={pkg.id}
                className="flex items-center justify-between rounded border border-slate-200 px-3 py-2 text-sm"
              >
                <span>
                  <strong>{pkg.name}</strong> ({pkg.depositPercent}% deposit)
                </span>
                <span>${(pkg.priceCents / 100).toLocaleString()}</span>
              </li>
            ))}
          </ul>
        </div>

        {error && (
          <p
            role="alert"
            className="rounded bg-red-50 px-3 py-2 text-sm text-red-700"
          >
            {error}
          </p>
        )}
        {createdSlug && (
          <p
            role="status"
            className="rounded bg-emerald-50 px-3 py-2 text-sm text-emerald-800"
          >
            Deal room created: <code>/deal-rooms/{createdSlug}</code>
          </p>
        )}

        <button
          type="submit"
          disabled={submitting}
          className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          {submitting ? "Creating..." : "Publish Deal Room"}
        </button>
      </form>
    </section>
  );
}
