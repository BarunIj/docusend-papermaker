import { WebauthnStepupPolicyPanel } from "@/components/webauthn-stepup-policy/WebauthnStepupPolicyPanel";

export const dynamic = "force-dynamic";

export default function Feature57Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F57</p>
        <h1 className="text-2xl font-semibold tracking-tight">Hardware-Key (WebAuthn) & Domain-SSO Step-Up</h1>
      </header>
      <WebauthnStepupPolicyPanel />
    </main>
  );
}
