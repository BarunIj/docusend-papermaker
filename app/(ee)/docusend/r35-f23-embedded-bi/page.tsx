import { EmbeddedBiPanel } from "@/components/embedded-bi/EmbeddedBiPanel";

export const dynamic = "force-dynamic";

export default function Feature23Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F23</p>
        <h1 className="text-2xl font-semibold tracking-tight">R37 Embedded Analytics & Executive Dashboards</h1>
      </header>
      <EmbeddedBiPanel />
    </main>
  );
}
