import { DealSignalBusPanel } from "@/components/deal-signal-bus/deal-signal-bus-panel";

export const dynamic = "force-dynamic";

export default function Feature77Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F77</p>
        <h1 className="text-2xl font-semibold tracking-tight">Webhook & R03 Workflow Bus for Deal Signals</h1>
      </header>
      <DealSignalBusPanel />
    </main>
  );
}
