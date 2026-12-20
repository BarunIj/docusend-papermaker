import { PageAnchoredQaPanel } from "@/components/page-anchored-qa/PageAnchoredQaPanel";

export const dynamic = "force-dynamic";

export default function Feature63Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F63</p>
        <h1 className="text-2xl font-semibold tracking-tight">Inline Page-Anchored Q&A & Bidder-Isolated Threads</h1>
      </header>
      <PageAnchoredQaPanel />
    </main>
  );
}
