import { CloudEventsOutboxPanel } from "@/components/cloudevents-outbox/CloudEventsOutboxPanel";

export const dynamic = "force-dynamic";

export default function Feature13Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F13</p>
        <h1 className="text-2xl font-semibold tracking-tight">R03 CloudEvents & Durable Workflow Bridge</h1>
      </header>
      <CloudEventsOutboxPanel />
    </main>
  );
}
