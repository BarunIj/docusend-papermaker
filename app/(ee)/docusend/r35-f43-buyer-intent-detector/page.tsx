import { BuyerIntentDetectorPanel } from "@/components/buyer-intent-detector/BuyerIntentDetectorPanel";

export const dynamic = "force-dynamic";

export default function Feature43Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F43</p>
        <h1 className="text-2xl font-semibold tracking-tight">Buyer Intent & Drop-Off Anomaly Detector</h1>
      </header>
      <BuyerIntentDetectorPanel />
    </main>
  );
}
