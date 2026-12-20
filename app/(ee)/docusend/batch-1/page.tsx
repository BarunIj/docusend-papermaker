"use client";

import React, { useState } from "react";

import type { DealRoomRecord } from "@/lib/deal-room/types";

import { AgencyPortalSettings } from "@/components/agency-portal/AgencyPortalSettings";
import { AgencyWorkspaceSwitcher } from "@/components/agency-portal/AgencyWorkspaceSwitcher";
import { CrmConnectionsPanel } from "@/components/crm-sync/CrmConnectionsPanel";
import { WebhookSubscriptionsPanel } from "@/components/crm-sync/WebhookSubscriptionsPanel";
import { DealRoomBuilder } from "@/components/deal-room/DealRoomBuilder";
import { DealRoomViewer } from "@/components/deal-room/DealRoomViewer";
import { PayToViewGate } from "@/components/paywall/pay-to-view-gate";
import { PaywallSettingsCard } from "@/components/paywall/paywall-settings-card";
import { UsageMeteringPanel } from "@/components/usage-metering/usage-metering-panel";

type Batch1Tab = "f01" | "f02" | "f06" | "f07" | "f10";

const TABS: Array<{ id: Batch1Tab; label: string }> = [
  { id: "f01", label: "ISSUE1-F01 Paywall" },
  { id: "f02", label: "ISSUE1-F02 Deal Room" },
  { id: "f06", label: "ISSUE1-F06 Agency Portal" },
  { id: "f07", label: "ISSUE1-F07 CRM Sync" },
  { id: "f10", label: "ISSUE1-F10 Usage Metering" },
];

export default function DocuSendBatch1Page() {
  const [teamId, setTeamId] = useState("team_default");
  const [linkId, setLinkId] = useState("link_default");
  const [activeTab, setActiveTab] = useState<Batch1Tab>("f01");
  const [gateUnlocked, setGateUnlocked] = useState(false);
  const [createdRoom, setCreatedRoom] = useState<DealRoomRecord | null>(null);

  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            DocuSend Core Commercialization — Batch 1 (ISSUE1-F01 .. ISSUE1-F10)
          </h1>
          <p className="text-sm text-slate-600">
            Live authenticated workspace for Pay-to-View Paywall, Interactive
            Deal Rooms, Agency White-Label Portal, CRM Sync &amp; Webhooks, and
            Usage Metering &amp; First-Link Onboarding.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-sm text-slate-700">
          <label className="flex items-center gap-2">
            <span>Active Team ID:</span>
            <input
              type="text"
              value={teamId}
              onChange={(e) => setTeamId(e.target.value)}
              className="rounded border border-slate-300 px-2.5 py-1 text-sm"
            />
          </label>
          <label className="flex items-center gap-2">
            <span>Active Link ID:</span>
            <input
              type="text"
              value={linkId}
              onChange={(e) => {
                setLinkId(e.target.value);
                setGateUnlocked(false);
              }}
              className="rounded border border-slate-300 px-2.5 py-1 text-sm"
            />
          </label>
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
        {activeTab === "f01" && (
          <div className="space-y-6">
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

        {activeTab === "f10" && <UsageMeteringPanel teamId={teamId} />}
      </div>
    </main>
  );
}
