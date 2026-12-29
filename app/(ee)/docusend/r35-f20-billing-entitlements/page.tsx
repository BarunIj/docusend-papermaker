import { BillingEntitlementsPanel } from "@/components/billing-entitlements/BillingEntitlementsPanel";

export const dynamic = "force-dynamic";

export default function Feature20Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F20</p>
        <h1 className="text-2xl font-semibold tracking-tight">Stripe/Usage Metering & Self-Serve Billing</h1>
      </header>
      <BillingEntitlementsPanel />
    </main>
  );
}
