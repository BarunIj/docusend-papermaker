import { ChineseWallIsolationPanel } from "@/components/chinese-wall-isolation/ChineseWallIsolationPanel";

export const dynamic = "force-dynamic";

export default function Feature56Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F56</p>
        <h1 className="text-2xl font-semibold tracking-tight">Multi-Stage Chinese-Wall & Clean-Team Isolation</h1>
      </header>
      <ChineseWallIsolationPanel />
    </main>
  );
}
