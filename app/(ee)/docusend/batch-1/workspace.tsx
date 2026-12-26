"use client";

import { useRouter } from "next/navigation";

import React, { useState } from "react";

import type { DealRoomRecord } from "@/lib/deal-room/types";

import { AgencyPortalSettings } from "@/components/agency-portal/AgencyPortalSettings";
import { AgencyWorkspaceSwitcher } from "@/components/agency-portal/AgencyWorkspaceSwitcher";
import { CrmConnectionsPanel } from "@/components/crm-sync/CrmConnectionsPanel";
import { WebhookSubscriptionsPanel } from "@/components/crm-sync/WebhookSubscriptionsPanel";
import { DealRoomBuilder } from "@/components/deal-room/DealRoomBuilder";
import { DealRoomViewer } from "@/components/deal-room/DealRoomViewer";
import type { ShareableDocument } from "@/components/onboarding/FirstLinkWizard";
import { PayToViewGate } from "@/components/paywall/pay-to-view-gate";
import { PaywallSettingsCard } from "@/components/paywall/paywall-settings-card";
import { UsageMeteringPanel } from "@/components/usage-metering/usage-metering-panel";

type Batch1Tab = "f01" | "f02" | "f06" | "f07" | "f10";

const TABS: Array<{ id: Batch1Tab; label: string }> = [
  { id: "f01", label: "Paywall" },
  { id: "f02", label: "Deal Room" },
  { id: "f06", label: "Agency Portal" },
  { id: "f07", label: "CRM Sync" },
  { id: "f10", label: "Usage Metering" },
];

export default function Workspace({
  teams,
  teamId,
  links,
  documents,
}: {
  teams: { id: string; name: string }[];
  teamId: string;
  links: { id: string; name: string | null }[];
  documents: ShareableDocument[];
}) {
  const router = useRouter();
  const [selectedLink, setLinkId] = useState("");
  const linkId =
    links.find((link) => link.id === selectedLink)?.id ?? links[0]?.id ?? "";
  const [activeTab, setActiveTab] = useState<Batch1Tab>("f10");
  const [gateUnlocked, setGateUnlocked] = useState(false);
  const [createdRoom, setCreatedRoom] = useState<DealRoomRecord | null>(null);

  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            DocuSend PaperMaker
          </h1>
        </div>
        <div className="flex max-w-full flex-wrap gap-3">
          <label>
            Workspace
            <select
              className="ml-2 max-w-full rounded border p-2"
              value={teamId}
              onChange={(event) =>
                router.push(
                  "/docusend/batch-1?team=" +
                    encodeURIComponent(event.target.value),
                )
              }
            >
              {teams.map((team) => (
                <option key={team.id} value={team.id}>
                  {team.name}
                </option>
              ))}
            </select>
          </label>
          {activeTab === "f01" && links.length > 0 && (
            <label>
              Document link
              <select
                className="ml-2 max-w-full rounded border p-2"
                value={linkId || links[0]?.id}
                onChange={(event) => {
                  setLinkId(event.target.value);
                  setGateUnlocked(false);
                }}
              >
                {links.map((link) => (
                  <option key={link.id} value={link.id}>
                    {link.name || link.id}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      </header>

      <nav aria-label="Batch 1 Feature Tabs" className="flex flex-wrap gap-2">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            aria-current={activeTab === tab.id ? "page" : undefined}
            className={`rounded-md border px-3 py-1.5 text-sm font-medium ${
              activeTab === tab.id
                ? "border-slate-900 bg-slate-900 text-white"
                : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </nav>

      <div>
        {activeTab === "f01" && !linkId && (
          <p>Create a document link to configure payment settings.</p>
        )}
        {activeTab === "f01" && linkId && (
          <div key={linkId} className="space-y-6">
            <PaywallSettingsCard linkId={linkId} />
            <PayToViewGate
              linkId={linkId}
              onUnlocked={() => setGateUnlocked(true)}
            >
              {gateUnlocked ? (
                <div
                  role="status"
                  className="rounded-md border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800"
                >
                  Paywall unlocked for link <strong>{linkId}</strong>.
                </div>
              ) : null}
            </PayToViewGate>
          </div>
        )}

        {activeTab === "f02" && (
          <div className="space-y-6">
            <DealRoomBuilder
              teamId={teamId}
              onCreated={(room) => setCreatedRoom(room)}
            />
            {createdRoom && <DealRoomViewer room={createdRoom} />}
          </div>
        )}

        {activeTab === "f06" && (
          <div className="space-y-6">
            <AgencyPortalSettings teamId={teamId} />
            <AgencyWorkspaceSwitcher teamId={teamId} />
          </div>
        )}

        {activeTab === "f07" && (
          <div className="space-y-6">
            <CrmConnectionsPanel teamId={teamId} />
            <WebhookSubscriptionsPanel teamId={teamId} />
          </div>
        )}

        {activeTab === "f10" && (
          <UsageMeteringPanel teamId={teamId} documents={documents} />
        )}
      </div>
    </main>
  );
}
