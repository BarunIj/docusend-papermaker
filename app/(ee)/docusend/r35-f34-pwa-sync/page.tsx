import { PwaSyncPanel } from "@/components/pwa-sync/PwaSyncPanel";

export const dynamic = "force-dynamic";

export default function Feature34Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F34</p>
        <h1 className="text-2xl font-semibold tracking-tight">Offline-First Responsive PWA & Push Alerts</h1>
      </header>
      <PwaSyncPanel />
    </main>
  );
}
