import { TestHardeningDashboard } from "@/components/test-hardening/TestHardeningDashboard";

export const dynamic = "force-dynamic";

export default function Feature01Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F01</p>
        <h1 className="text-2xl font-semibold tracking-tight">Zero-to-1500+ Automated Test Hardening</h1>
      </header>
      <TestHardeningDashboard />
    </main>
  );
}
