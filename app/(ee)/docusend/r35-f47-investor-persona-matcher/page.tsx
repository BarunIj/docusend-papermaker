import { InvestorPersonaMatcherPanel } from "@/components/investor-persona-matcher/InvestorPersonaMatcherPanel";

export const dynamic = "force-dynamic";

export default function Feature47Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F47</p>
        <h1 className="text-2xl font-semibold tracking-tight">Investor/Acquirer Persona & Thesis Matcher</h1>
      </header>
      <InvestorPersonaMatcherPanel />
    </main>
  );
}
