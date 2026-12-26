"use client";

import React, { useState } from "react";

import {
  DEAL_STAGE_ORDER,
  type DealRoomRecord,
  type DealStage,
} from "@/lib/deal-room/types";

export interface DealRoomViewerProps {
  room: DealRoomRecord;
  initialStage?: DealStage;
  buyerToken?: string;
}

export function DealRoomViewer({
  room,
  initialStage = "VIEWED",
  buyerToken,
}: DealRoomViewerProps) {
  const [stage, setStage] = useState<DealStage>(initialStage);
  const [selectedPackageId, setSelectedPackageId] = useState<string>(
    room.packages[0]?.id ?? "",
  );
  const [email, setEmail] = useState("");
  const [sessionToken, setSessionToken] = useState(buyerToken);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const stageIndex = DEAL_STAGE_ORDER.indexOf(stage);

  async function submitTransition(
    targetStage: DealStage,
    extra: Record<string, unknown>,
  ) {
    setBusy(true);
    setError(null);
    try {
      let token = sessionToken;
      if (!token) {
        const view = await fetch(
          `/api/v2/deal-rooms/${encodeURIComponent(room.slug)}/advance`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "VIEW", buyerEmail: email }),
          },
        );
        const body = await view.json();
        if (!view.ok || !body.buyerToken) {
          setError(body.error || "Unable to start a session.");
          return;
        }
        token = body.buyerToken;
        setSessionToken(token);
      }
      const res = await fetch(
        `/api/v2/deal-rooms/${encodeURIComponent(room.slug)}/advance`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            targetStage,
            idempotencyKey: `${room.slug}:${targetStage}:${Date.now()}`,
            ...extra,
          }),
        },
      );
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Unable to advance deal stage.");
        return;
      }
      setStage(data.session.stage);
    } catch {
      setError("Network error while updating deal status.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <article
      aria-label={`Deal Room: ${room.title}`}
      className="mx-auto max-w-3xl rounded-xl border border-slate-200 bg-white p-6 shadow-sm"
    >
      <header>
        <h1 className="text-2xl font-bold text-slate-900">{room.title}</h1>
        <ol
          aria-label="Deal progress"
          className="mt-4 grid grid-cols-5 gap-2 text-center text-xs font-medium"
        >
          {DEAL_STAGE_ORDER.map((step, idx) => {
            const completed = idx <= stageIndex;
            return (
              <li
                key={step}
                aria-current={idx === stageIndex ? "step" : undefined}
                className={`rounded-md px-2 py-1.5 ${
                  completed
                    ? "bg-emerald-600 text-white"
                    : "bg-slate-100 text-slate-500"
                }`}
              >
                {step}
              </li>
            );
          })}
        </ol>
      </header>

      <section className="mt-6 space-y-3" aria-label="Pricing packages">
        {room.packages.map((pkg) => {
          const isSelected = selectedPackageId === pkg.id;
          return (
            <label
              key={pkg.id}
              className={`flex cursor-pointer items-start justify-between rounded-lg border p-4 ${
                isSelected
                  ? "border-indigo-600 bg-indigo-50/40"
                  : "border-slate-200"
              }`}
            >
              <div className="flex items-start gap-3">
                <input
                  type="radio"
                  name="deal-package"
                  value={pkg.id}
                  checked={isSelected}
                  disabled={stage !== "VIEWED" || busy}
                  onChange={() => setSelectedPackageId(pkg.id)}
                  className="mt-1"
                />
                <div>
                  <div className="font-semibold text-slate-900">{pkg.name}</div>
                  <p className="text-sm text-slate-600">{pkg.description}</p>
                </div>
              </div>
              <div className="text-right">
                <div className="font-semibold text-slate-900">
                  {room.currency} {(pkg.priceCents / 100).toLocaleString()}
                </div>
                <div className="text-xs text-slate-500">
                  {pkg.depositPercent}% deposit
                </div>
              </div>
            </label>
          );
        })}
      </section>

      {error && (
        <p
          role="alert"
          className="mt-4 rounded bg-red-50 px-3 py-2 text-sm text-red-700"
        >
          {error}
        </p>
      )}

      <footer className="mt-6 flex items-center justify-end gap-3">
        {!sessionToken && (
          <label>
            Buyer email{" "}
            <input
              type="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
        )}
        {stage === "SELECTED" && (
          <p role="status">
            Quote confirmed. Waiting for a verified signature.
          </p>
        )}
        {stage === "VIEWED" && (
          <button
            type="button"
            disabled={
              busy || !selectedPackageId || (!sessionToken && !email.trim())
            }
            onClick={() =>
              submitTransition("SELECTED", { packageId: selectedPackageId })
            }
            className="rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
          >
            {busy ? "Locking quote..." : "Confirm package"}
          </button>
        )}
        {stage === "BOOKED" && (
          <p role="status" className="text-sm font-medium text-emerald-700">
            Proposal signed, deposit paid, and kickoff call booked.
          </p>
        )}
      </footer>
    </article>
  );
}
