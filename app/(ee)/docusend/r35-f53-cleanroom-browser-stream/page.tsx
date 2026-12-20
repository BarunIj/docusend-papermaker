import { CleanroomBrowserStreamPanel } from "@/components/cleanroom-browser-stream/CleanroomBrowserStreamPanel";

export const dynamic = "force-dynamic";

export default function Feature53Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F53</p>
        <h1 className="text-2xl font-semibold tracking-tight">Ephemeral Clean-Room Browser Streaming</h1>
      </header>
      <CleanroomBrowserStreamPanel />
    </main>
  );
}
