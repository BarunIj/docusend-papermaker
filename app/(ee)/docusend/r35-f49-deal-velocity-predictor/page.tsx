import { DealVelocityPredictorPanel } from "@/components/deal-velocity-predictor/DealVelocityPredictorPanel";

export const dynamic = "force-dynamic";

export default function Feature49Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F49</p>
        <h1 className="text-2xl font-semibold tracking-tight">Deal Velocity & Term-Sheet Readiness Predictor</h1>
      </header>
      <DealVelocityPredictorPanel />
    </main>
  );
}
