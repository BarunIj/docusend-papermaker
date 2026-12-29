"use client";

import { useCallback, useEffect, useState } from "react";
import type {
  ComplianceStandard,
  NdaRoomUnlockGateRecord,
} from "@/lib/nda-room-unlock/types";

export interface NdaRoomUnlockPanelProps {
  teamId: string;
  defaultDataroomId?: string;
}

interface ApiListResponse {
  gates: NdaRoomUnlockGateRecord[];
  degraded?: boolean;
  error?: string;
}

const API_ENDPOINT = "/api/v2/docusend_papermaker/nda-room-unlock";

export function NdaRoomUnlockPanel({
  teamId,
  defaultDataroomId = "",
}: NdaRoomUnlockPanelProps) {
  const [gates, setGates] = useState<NdaRoomUnlockGateRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [degraded, setDegraded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const [dataroomId, setDataroomId] = useState(defaultDataroomId);
  const [ndaTemplateHash, setNdaTemplateHash] = useState("");
  const [requiredQuorum, setRequiredQuorum] = useState(2);
  const [complianceStandard, setComplianceStandard] =
    useState<ComplianceStandard>("ESIGN_EIDAS");

  const [signTargetId, setSignTargetId] = useState<string | null>(null);
  const [signerEmail, setSignerEmail] = useState("");
  const [signerFullName, setSignerFullName] = useState("");
  const [clickwrapAccepted, setClickwrapAccepted] = useState(false);

  const fetchGates = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const url = `${API_ENDPOINT}?teamId=${encodeURIComponent(teamId)}`;
      const res = await fetch(url, {
        method: "GET",
        headers: { accept: "application/json" },
        cache: "no-store",
      });
      const data = (await res.json()) as ApiListResponse;
      if (!res.ok) {
        setError(data.error ?? `Request failed (${res.status}).`);
        if (res.status === 503) setDegraded(true);
        return;
      }
      setGates(data.gates ?? []);
      setDegraded(Boolean(data.degraded));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load NDA gates.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void fetchGates();
  }, [fetchGates]);

  async function handleCreateGate(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setSuccessMessage(null);
    try {
      const res = await fetch(API_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "create",
          teamId,
          dataroomId: dataroomId.trim(),
          ndaTemplateHash: ndaTemplateHash.trim(),
          requiredQuorum: Number(requiredQuorum),
          complianceStandard,
        }),
      });
      const data = (await res.json()) as {
        gate?: NdaRoomUnlockGateRecord;
        error?: string;
        degraded?: boolean;
      };
      if (!res.ok) {
        setError(data.error ?? `Failed to create gate (${res.status}).`);
        if (res.status === 503) setDegraded(true);
        return;
      }
      setDegraded(Boolean(data.degraded));
      setSuccessMessage(
        `Created NDA unlock gate for dataroom ${data.gate?.dataroomId ?? dataroomId}.`,
      );
      setNdaTemplateHash("");
      await fetchGates();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create gate.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSignGate(gate: NdaRoomUnlockGateRecord) {
    setSubmitting(true);
    setError(null);
    setSuccessMessage(null);
    try {
      const res = await fetch(API_ENDPOINT, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "sign",
          teamId,
          gateId: gate.id,
          expectedVersion: gate.version,
          signerEmail: signerEmail.trim(),
          signerFullName: signerFullName.trim(),
          clickwrapAccepted,
        }),
      });
      const data = (await res.json()) as {
        gate?: NdaRoomUnlockGateRecord;
        issuedAclGrantToken?: string;
        error?: string;
      };
      if (!res.ok) {
        setError(data.error ?? `Failed to sign gate (${res.status}).`);
        if (res.status === 503) setDegraded(true);
        return;
      }
      const nextStatus = data.gate?.status ?? gate.status;
      setSuccessMessage(
        nextStatus === "UNLOCKED"
          ? `Quorum reached! Room unlocked and ACL grant token issued.`
          : `Signature recorded (${data.gate?.signedCount ?? 0}/${gate.requiredQuorum}). Waiting for remaining signers.`,
      );
      setSignTargetId(null);
      setSignerEmail("");
      setSignerFullName("");
      setClickwrapAccepted(false);
      await fetchGates();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to sign gate.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeleteGate(gateId: string) {
    setSubmitting(true);
    setError(null);
    setSuccessMessage(null);
    try {
      const url = `${API_ENDPOINT}?teamId=${encodeURIComponent(teamId)}&gateId=${encodeURIComponent(gateId)}`;
      const res = await fetch(url, { method: "DELETE" });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? `Failed to delete gate (${res.status}).`);
        return;
      }
      setSuccessMessage(`Deleted NDA unlock gate ${gateId}.`);
      await fetchGates();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete gate.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="space-y-6 rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
      <header className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Automated NDA Clickwrap-to-Room Unlock
          </h2>
          <p className="text-sm text-slate-600">
            Multi-signer quorum gating with ESIGN/eIDAS PKI certificates and
            SHA-256 ACL unlock tokens.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void fetchGates()}
          disabled={loading}
          className="rounded border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Refresh
        </button>
      </header>

      {degraded && (
        <div
          role="status"
          className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
        >
          Degraded mode active: the circuit breaker detected recent upstream
          errors for this tenant. Some mutations may return 503.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800"
        >
          {error}
        </div>
      )}

      {successMessage && (
        <div
          role="status"
          className="rounded-md border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900"
        >
          {successMessage}
        </div>
      )}

      <form
        onSubmit={(e) => void handleCreateGate(e)}
        className="grid grid-cols-1 gap-3 rounded-md border border-slate-200 bg-slate-50 p-4 md:grid-cols-4"
      >
        <input
          type="text"
          required
          placeholder="Dataroom ID"
          value={dataroomId}
          onChange={(e) => setDataroomId(e.target.value)}
          className="rounded border border-slate-300 px-3 py-2 text-sm"
        />
        <input
          type="text"
          required
          placeholder="NDA Template Hash / Text"
          value={ndaTemplateHash}
          onChange={(e) => setNdaTemplateHash(e.target.value)}
          className="rounded border border-slate-300 px-3 py-2 text-sm"
        />
        <input
          type="number"
          min={1}
          max={50}
          required
          value={requiredQuorum}
          onChange={(e) => setRequiredQuorum(Number(e.target.value))}
          className="rounded border border-slate-300 px-3 py-2 text-sm"
        />
        <div className="flex gap-2">
          <select
            value={complianceStandard}
            onChange={(e) =>
              setComplianceStandard(e.target.value as ComplianceStandard)
            }
            className="flex-1 rounded border border-slate-300 px-2 py-2 text-sm"
          >
            <option value="ESIGN_EIDAS">ESIGN_EIDAS</option>
            <option value="ESIGN">ESIGN</option>
            <option value="EIDAS_AES">EIDAS_AES</option>
            <option value="EIDAS_QES">EIDAS_QES</option>
          </select>
          <button
            type="submit"
            disabled={submitting}
            className="rounded bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            Create
          </button>
        </div>
      </form>

      {loading ? (
        <div className="py-8 text-center text-sm text-slate-500">
          Loading NDA room unlock gates...
        </div>
      ) : gates.length === 0 ? (
        <div className="rounded-md border border-dashed border-slate-300 py-8 text-center text-sm text-slate-500">
          No NDA room unlock gates configured for this team yet.
        </div>
      ) : (
        <ul className="space-y-4">
          {gates.map((gate) => (
            <li
              key={gate.id}
              className="rounded-md border border-slate-200 p-4 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-medium text-slate-900">
                    Dataroom: {gate.dataroomId}
                  </span>
                  <span className="ml-3 rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                    {gate.status}
                  </span>
                  <span className="ml-2 text-xs text-slate-500">
                    v{gate.version} · {gate.complianceStandard}
                  </span>
                </div>
                <div className="flex items-center gap-2 text-sm">
                  <span className="font-mono text-slate-700">
                    {gate.signedCount}/{gate.requiredQuorum} signed
                  </span>
                  {gate.status === "PENDING_QUORUM" && (
                    <button
                      type="button"
                      onClick={() => setSignTargetId(gate.id)}
                      className="rounded bg-blue-600 px-3 py-1 text-xs font-medium text-white hover:bg-blue-700"
                    >
                      Execute Clickwrap
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleDeleteGate(gate.id)}
                    className="rounded border border-red-200 px-3 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                  >
                    Delete
                  </button>
                </div>
              </div>

              {gate.aclGrantTokenHash && (
                <p className="truncate font-mono text-xs text-emerald-700">
                  ACL Grant Token SHA-256: {gate.aclGrantTokenHash}
                </p>
              )}

              {gate.redlineFindings.length > 0 && (
                <div className="rounded bg-amber-50 p-2 text-xs text-amber-900">
                  R38 Redline Findings: {gate.redlineFindings.length}
                </div>
              )}

              {signTargetId === gate.id && (
                <div className="grid grid-cols-1 gap-2 rounded bg-slate-50 p-3 md:grid-cols-4">
                  <input
                    type="text"
                    placeholder="Signer Full Name"
                    value={signerFullName}
                    onChange={(e) => setSignerFullName(e.target.value)}
                    className="rounded border border-slate-300 px-2 py-1.5 text-sm"
                  />
                  <input
                    type="email"
                    placeholder="signer@company.com"
                    value={signerEmail}
                    onChange={(e) => setSignerEmail(e.target.value)}
                    className="rounded border border-slate-300 px-2 py-1.5 text-sm"
                  />
                  <label className="flex items-center gap-2 text-xs text-slate-700">
                    <input
                      type="checkbox"
                      checked={clickwrapAccepted}
                      onChange={(e) => setClickwrapAccepted(e.target.checked)}
                    />
                    I accept the NDA clickwrap
                  </label>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={submitting || !clickwrapAccepted}
                      onClick={() => void handleSignGate(gate)}
                      className="rounded bg-blue-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                    >
                      Sign
                    </button>
                    <button
                      type="button"
                      onClick={() => setSignTargetId(null)}
                      className="rounded border border-slate-300 px-3 py-1.5 text-xs text-slate-700"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
