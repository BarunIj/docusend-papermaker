import { WhiteLabelDomainsPanel } from "@/components/white-label-domains/WhiteLabelDomainsPanel";

export const dynamic = "force-dynamic";

export default function Feature10Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F10</p>
        <h1 className="text-2xl font-semibold tracking-tight">White Label Domains</h1>
      </header>
      <WhiteLabelDomainsPanel />
    </main>
  );
}
