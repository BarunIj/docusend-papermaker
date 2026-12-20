import { FederatedSharingPanel } from "@/components/federated-sharing/FederatedSharingPanel";

export const dynamic = "force-dynamic";

export default function Feature37Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F37</p>
        <h1 className="text-2xl font-semibold tracking-tight">Cross-Org Federated Sharing & Data Marketplace</h1>
      </header>
      <FederatedSharingPanel />
    </main>
  );
}
