import { DesktopSyncPanel } from "@/components/desktop-sync/DesktopSyncPanel";

export const dynamic = "force-dynamic";

export default function Feature39Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F39</p>
        <h1 className="text-2xl font-semibold tracking-tight">Standalone Desktop Application Encrypted Delta Sync</h1>
      </header>
      <DesktopSyncPanel />
    </main>
  );
}
