import { EnterpriseScimPanel } from "@/components/enterprise-scim/EnterpriseScimPanel";

export const dynamic = "force-dynamic";

export default function Feature27Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F27</p>
        <h1 className="text-2xl font-semibold tracking-tight">SSO (SAML/OIDC), SCIM & Immutable Audit Log</h1>
      </header>
      <EnterpriseScimPanel />
    </main>
  );
}
