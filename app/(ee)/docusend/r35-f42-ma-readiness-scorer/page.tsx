import { MaReadinessScorerPanel } from "@/components/ma-readiness-scorer/MaReadinessScorerPanel";

export const dynamic = "force-dynamic";

export default function Feature42Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F42</p>
        <h1 className="text-2xl font-semibold tracking-tight">Automated M&A Index & Readiness Gap Scorer</h1>
      </header>
      <MaReadinessScorerPanel />
    </main>
  );
}
