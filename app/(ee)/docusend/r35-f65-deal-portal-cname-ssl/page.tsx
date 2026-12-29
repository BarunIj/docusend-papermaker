import { DealPortalCnameSslPanel } from "@/components/deal-portal-cname-ssl/DealPortalCnameSslPanel";

export const dynamic = "force-dynamic";

export default function Feature65Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F65</p>
        <h1 className="text-2xl font-semibold tracking-tight">Custom White-Label Deal Portal & CNAME Edge SSL</h1>
      </header>
      <DealPortalCnameSslPanel />
    </main>
  );
}
