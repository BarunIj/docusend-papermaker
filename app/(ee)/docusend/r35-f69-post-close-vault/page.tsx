import { PostCloseVaultPanel } from "@/components/post-close-vault/post-close-vault-panel";

export const dynamic = "force-dynamic";

export default function Feature69Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F69</p>
        <h1 className="text-2xl font-semibold tracking-tight">Post-Close Transition & Earnout Handover Vault</h1>
      </header>
      <PostCloseVaultPanel />
    </main>
  );
}
