import { OnboardingTemplatesPanel } from "@/components/onboarding-templates/OnboardingTemplatesPanel";

export const dynamic = "force-dynamic";

export default function Feature19Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F19</p>
        <h1 className="text-2xl font-semibold tracking-tight">Zero-Friction Importer & Interactive Templates</h1>
      </header>
      <OnboardingTemplatesPanel />
    </main>
  );
}
