import { CanaryHoneypotTrapPanel } from "@/components/canary-honeypot-trap/CanaryHoneypotTrapPanel";

export const dynamic = "force-dynamic";

export default function Feature60Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F60</p>
        <h1 className="text-2xl font-semibold tracking-tight">Canary Honeypot Document & Leak Trap</h1>
      </header>
      <CanaryHoneypotTrapPanel />
    </main>
  );
}
