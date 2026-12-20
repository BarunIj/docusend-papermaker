import { VersionDiffOverlayPanel } from "@/components/version-diff-overlay/VersionDiffOverlayPanel";

export const dynamic = "force-dynamic";

export default function Feature50Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F50</p>
        <h1 className="text-2xl font-semibold tracking-tight">Redline & Version-Diff Visual Overlay</h1>
      </header>
      <VersionDiffOverlayPanel />
    </main>
  );
}
