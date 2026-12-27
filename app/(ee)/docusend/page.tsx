import Link from "next/link";

import React from "react";

// Each shipped console registers next to its page. Webpack puts only these
// static descriptors in the server bundle. The client cannot supply a URL.
declare const require: {
  context: (
    folder: string,
    recursive: boolean,
    pattern: RegExp,
  ) => {
    (name: string): { title: string; description: string };
    keys(): string[];
  };
};
const catalog = require.context(".", true, /^\.\/[a-z0-9-]+\/tool\.json$/);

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
];

export default function DocuSendPlatformHubPage() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="border-b border-slate-200 pb-4">
        <h1 className="text-2xl font-bold text-slate-900">
          DocuSend Enterprise Platform Hub
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Open the tools available in this workspace. Additional consoles will
          appear as they ship.
        </p>
      </header>

      <section
        aria-label="DocuSend Batch Consoles"
        className="grid gap-4 md:grid-cols-2 lg:grid-cols-3"
      >
        {catalog
          .keys()
          .sort()
          .map((name) => {
            const item = catalog(name);
            return (
              <Link
                key={name}
                href={"/docusend/" + name.split("/")[1]}
                className="rounded-lg border border-slate-200 p-5 hover:border-slate-900"
              >
                <h2 className="font-semibold">{item.title}</h2>
                <p className="mt-2 text-sm text-slate-600">
                  {item.description}
                </p>
              </Link>
            );
          })}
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
