import { SovereignDeployPanel } from "@/components/sovereign-deploy/SovereignDeployPanel";

export const dynamic = "force-dynamic";

export default function Feature31Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F31</p>
        <h1 className="text-2xl font-semibold tracking-tight">Air-Gapped Sovereign Docker/Helm Bundle</h1>
      </header>
      <SovereignDeployPanel />
    </main>
  );
}
