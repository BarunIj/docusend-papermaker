import { CrmDealSyncPanel } from "@/components/crm-deal-sync/crm-deal-sync-panel";

export const dynamic = "force-dynamic";

export default function Feature72Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F72</p>
        <h1 className="text-2xl font-semibold tracking-tight">Bidirectional CRM Deal-Stage & Contact Sync</h1>
      </header>
      <CrmDealSyncPanel />
    </main>
  );
}
