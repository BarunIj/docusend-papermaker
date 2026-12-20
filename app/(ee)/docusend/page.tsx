import Link from "next/link";

import React from "react";

interface BatchHubEntry {
  batch: number;
  href: string;
  title: string;
  featureRange: string;
  features: string[];
}

const BATCHES: BatchHubEntry[] = [
  {
    batch: 1,
    href: "/docusend/batch-1",
    title: "Core Commercialization",
    featureRange: "ISSUE1-F01 .. ISSUE1-F10",
    features: [
      "ISSUE1-F01 Pay-to-View Paywall",
      "ISSUE1-F02 Interactive Deal Room",
      "ISSUE1-F06 Agency White-Label Portal",
      "ISSUE1-F07 CRM Sync & Webhooks",
      "ISSUE1-F10 Usage Metering & First-Link Onboarding",
    ],
  },
  {
    batch: 2,
    href: "/docusend/batch-2",
    title: "VDR Foundation & Controls",
    featureRange: "R35-F01 .. R35-F05",
    features: [
      "R35-F01 CI Quality Snapshots",
      "R35-F02 Tracked Investor Analytics",
      "R35-F03 Multi-Tier Virtual Data Rooms",
      "R35-F04 Dynamic Watermarks & Screenshot Fence",
      "R35-F05 Inline R33 NDA Clickwrap Gate",
    ],
  },
  {
    batch: 3,
    href: "/docusend/batch-3",
    title: "Enterprise Operations — Security & AI",
    featureRange: "R35-F06 .. R35-F10",
    features: [
      "R35-F06 VDR AI Q&A",
      "R35-F07 Granular ReBAC",
      "R35-F08 White-Label Domains",
      "R35-F09 Authzed ReBAC",
      "R35-F10 AI Router & DLP",
    ],
  },
  {
    batch: 4,
    href: "/docusend/batch-4",
    title: "Enterprise Operations — Observability & Search",
    featureRange: "R35-F11 .. R35-F15",
    features: [
      "R35-F11 Telemetry & SLO",
      "R35-F12 MCP Gateway",
      "R35-F13 CloudEvents Outbox",
      "R35-F14 Hybrid Search",
      "R35-F15 CI Quality Snapshots",
    ],
  },
  {
    batch: 5,
    href: "/docusend/batch-5",
    title: "Enterprise Operations — Platform & Billing",
    featureRange: "R35-F16 .. R35-F20",
    features: [
      "R35-F16 OpenAPI/gRPC & SDKs",
      "R35-F17 Storage Partitions",
      "R35-F18 E2EE Vault",
      "R35-F19 Onboarding Importer",
      "R35-F20 Billing Entitlements",
    ],
  },
  {
    batch: 6,
    href: "/docusend/batch-6",
    title: "Enterprise Operations — Collab & Export",
    featureRange: "R35-F21 .. R35-F25",
    features: [
      "R35-F21 Edge Caching & Latency",
      "R35-F22 CRDT Co-Editing",
      "R35-F23 Embedded BI",
      "R35-F24 Deterministic PDF Export",
      "R35-F25 Feature Flags SDK",
    ],
  },
  {
    batch: 7,
    href: "/docusend/batch-7",
    title: "Enterprise Operations — Identity & Multimodal",
    featureRange: "R35-F26 .. R35-F30",
    features: [
      "R35-F26 Branded Email Pipe",
      "R35-F27 SSO, SCIM & Audit",
      "R35-F28 LightRAG Graph",
      "R35-F29 Voice & TTS",
      "R35-F30 Neural OCR",
    ],
  },
  {
    batch: 8,
    href: "/docusend/batch-8",
    title: "Sovereign & Autonomous Platform",
    featureRange: "R35-F31 .. R35-F35",
    features: [
      "R35-F31 Sovereign Deploy",
      "R35-F32 Plugin Runtime",
      "R35-F33 i18n & RTL Pack",
      "R35-F34 Offline PWA Sync",
      "R35-F35 Autonomous Agent v2",
    ],
  },
  {
    batch: 9,
    href: "/docusend/batch-9",
    title: "Global Scale & Platform Integration",
    featureRange: "R35-F36 .. R35-F40",
    features: [
      "R35-F36 Multi-Region",
      "R35-F37 Federated Sharing",
      "R35-F38 Standalone Web",
      "R35-F39 Standalone Desktop",
      "R35-F40 Platform Integration",
    ],
  },
  {
    batch: 10,
    href: "/docusend/batch-10",
    title: "AI-Native Deal Operating System",
    featureRange: "R35-F41 .. R35-F45",
    features: [
      "R35-F41 Diligence Q&A Triage",
      "R35-F42 M&A Readiness Scorer",
      "R35-F43 Buyer Intent Detector",
      "R35-F44 Metric Drift Scanner",
      "R35-F45 Ghost-Buyer Alerts",
    ],
  },
  {
    batch: 11,
    href: "/docusend/batch-11",
    title: "Deal Intelligence & Redline Suite",
    featureRange: "R35-F46 .. R35-F50",
    features: [
      "R35-F46 Semantic VDR Search",
      "R35-F47 Persona Matcher",
      "R35-F48 Smart Folder Indexer",
      "R35-F49 Deal Velocity Predictor",
      "R35-F50 Redline Diff Overlay",
    ],
  },
  {
    batch: 12,
    href: "/docusend/batch-12",
    title: "Zero-Trust IRM & Redaction Suite",
    featureRange: "R35-F51 .. R35-F55",
    features: [
      "R35-F51 Excel Cell Masking",
      "R35-F52 Forensic Watermark Grid",
      "R35-F53 Clean-Room Streaming",
      "R35-F54 PII/MNPI Redaction Gate",
      "R35-F55 Remote UNshare Fence",
    ],
  },
  {
    batch: 13,
    href: "/docusend/batch-13",
    title: "Enterprise Governance & Forensics",
    featureRange: "R35-F56 .. R35-F60",
    features: [
      "R35-F56 Chinese-Wall Isolation",
      "R35-F57 WebAuthn Step-Up",
      "R35-F58 Hash-Chained Audit",
      "R35-F59 Dual-Custody Release",
      "R35-F60 Canary Honeypot Trap",
    ],
  },
  {
    batch: 14,
    href: "/docusend/batch-14",
    title: "Deal Viewer & Portal Suite",
    featureRange: "R35-F61 .. R35-F65",
    features: [
      "R35-F61 Pitch Narration Deck",
      "R35-F62 Sandboxed Previewer",
      "R35-F63 Page-Anchored Q&A",
      "R35-F64 Translation Overlay",
      "R35-F65 Deal Portal CNAME SSL",
    ],
  },
  {
    batch: 15,
    href: "/docusend/batch-15",
    title: "Live Deal Execution & Offline Briefcase",
    featureRange: "R35-F66 .. R35-F70",
    features: [
      "R35-F66 Live Co-Browsing Walkthrough",
      "R35-F67 Automated NDA Room Unlock",
      "R35-F68 Dynamic Cap-Table Sandbox",
      "R35-F69 Post-Close Earnout Vault",
      "R35-F70 Offline Encrypted Briefcase",
    ],
  },
  {
    batch: 16,
    href: "/docusend/batch-16",
    title: "Agentic MCP, CRM Sync, 90-Day Pass & Cloud Mirror",
    featureRange: "R35-F71 .. R35-F75",
    features: [
      "R35-F71 VDR MCP Protocol",
      "R35-F72 Bidirectional CRM Sync",
      "R35-F73 90-Day Deal Pass",
      "R35-F74 Pitch Publish Pipeline",
      "R35-F75 Cloud Delta Mirror",
    ],
  },
  {
    batch: 17,
    href: "/docusend/batch-17",
    title: "LP Fanout, Signal Bus, Benchmarks, AI Licensing & NL Execution",
    featureRange: "R35-F76 .. R35-F80",
    features: [
      "R35-F76 LP Batch Room Generator",
      "R35-F77 Deal Signal Bus & Webhooks",
      "R35-F78 Portfolio Benchmarks (k>=20)",
      "R35-F79 Open-Weight AI Licensing Audit",
      "R35-F80 Autonomous NL AI Execution",
    ],
  },
];

export default function DocuSendPlatformHubPage() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="border-b border-slate-200 pb-4">
        <h1 className="text-2xl font-bold text-slate-900">
          DocuSend Enterprise Platform Hub
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Unified navigation across all 14 completed batch consoles (70
          implemented features: ISSUE1-F01 .. ISSUE1-F10 and R35-F01 ..
          R35-F65).
        </p>
      </header>

      <section
        aria-label="DocuSend Batch Consoles"
        className="grid gap-4 md:grid-cols-2 lg:grid-cols-3"
      >
        {BATCHES.map((entry) => (
          <Link
            key={entry.batch}
            href={entry.href}
            className="flex flex-col justify-between rounded-lg border border-slate-200 bg-white p-5 shadow-sm transition hover:border-slate-900 hover:shadow"
          >
            <div>
              <div className="flex items-center justify-between gap-2 text-xs font-medium text-slate-500">
                <span>Batch {entry.batch}</span>
                <span className="rounded bg-slate-100 px-2 py-0.5 text-slate-700">
                  {entry.featureRange}
                </span>
              </div>
              <h2 className="mt-2 text-base font-semibold text-slate-900">
                {entry.title}
              </h2>
              <ul className="mt-3 space-y-1 text-xs text-slate-600">
                {entry.features.map((feature) => (
                  <li key={feature}>{feature}</li>
                ))}
              </ul>
            </div>
            <div className="mt-4 text-xs font-medium text-slate-900">
              Open Console →
            </div>
          </Link>
        ))}
      </section>
    </main>
  );
}
