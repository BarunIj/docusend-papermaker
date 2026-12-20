import { AiRouterDlpPanel } from "@/components/ai-router-dlp/AiRouterDlpPanel";

export const dynamic = "force-dynamic";

export default function Feature06Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F06</p>
        <h1 className="text-2xl font-semibold tracking-tight">Ai Router Dlp</h1>
      </header>
      <AiRouterDlpPanel />
    </main>
  );
}
