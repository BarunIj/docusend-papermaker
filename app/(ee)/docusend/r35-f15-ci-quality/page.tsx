import { CiQualityPanel } from "@/components/ci-quality/CiQualityPanel";

export const dynamic = "force-dynamic";

export default function Feature15Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F15</p>
        <h1 className="text-2xl font-semibold tracking-tight">Automated Contract, Load & Regression CI Suite</h1>
      </header>
      <CiQualityPanel />
    </main>
  );
}
