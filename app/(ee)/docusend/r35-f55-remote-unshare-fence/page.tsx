import { RemoteUnshareFencePanel } from "@/components/remote-unshare-fence/RemoteUnshareFencePanel";

export const dynamic = "force-dynamic";

export default function Feature55Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F55</p>
        <h1 className="text-2xl font-semibold tracking-tight">Remote UNshare™ Kill-Switch & IP/ASN Fence</h1>
      </header>
      <RemoteUnshareFencePanel />
    </main>
  );
}
