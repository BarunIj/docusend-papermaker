import { ApiSdkPanel } from "@/components/api-sdk/ApiSdkPanel";

export const dynamic = "force-dynamic";

export default function Feature16Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F16</p>
        <h1 className="text-2xl font-semibold tracking-tight">Frozen v1.0 OpenAPI/gRPC & Typed Client SDKs</h1>
      </header>
      <ApiSdkPanel />
    </main>
  );
}
