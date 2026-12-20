import { LiveCobrowsingPanel } from "@/components/live-cobrowsing/live-cobrowsing-panel";

export const dynamic = "force-dynamic";

export default function Feature66Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F66</p>
        <h1 className="text-2xl font-semibold tracking-tight">Live Co-Browsing & Guided Investor Walkthrough</h1>
      </header>
      <LiveCobrowsingPanel />
    </main>
  );
}
