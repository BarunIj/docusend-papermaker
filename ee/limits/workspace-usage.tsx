import Link from "next/link";

import { useState } from "react";

import { useTeam } from "@/context/team-context";
import { ArrowUpRight, Check } from "lucide-react";
import { mutate } from "swr";

import { supportEmail } from "@/lib/site-url";
import { usePlan } from "@/lib/swr/use-billing";

import { Button } from "@/components/ui/button";

import {
  BUSINESS_PLAN_LIMITS,
  FREE_PLAN_LIMITS,
  PRO_PLAN_LIMITS,
} from "./constants";
import { useLimits } from "./swr-handler";
import { type Resource, hasCapacity, resourceNames } from "./usage";

const resources = Object.keys(resourceNames) as Resource[];
const plans = [
  { id: "free", name: "Free", limits: FREE_PLAN_LIMITS },
  { id: "pro", name: "Pro", limits: PRO_PLAN_LIMITS },
  { id: "agency", name: "Agency", limits: BUSINESS_PLAN_LIMITS },
] as const;

export function WorkspaceUsage({ compare }: { compare: boolean }) {
  const { currentTeamId: teamId } = useTeam();
  const { limits, error } = useLimits();
  const {
    plan,
    originalPlan,
    planName,
    canManageBilling,
    razorpayEnabled,
    razorpay,
    isTrial,
    error: planError,
    loading,
  } = usePlan();
  const [action, setAction] = useState("");
  const [message, setMessage] = useState("");
  const [confirm, setConfirm] = useState(false);

  async function update(
    action: "checkout" | "refresh" | "cancel",
    tier?: "pro" | "agency",
  ) {
    setAction(tier ?? action);
    setMessage("");
    try {
      const response = await fetch(
        "/api/teams/" + teamId + "/billing/razorpay",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, tier }),
        },
      );
      const data = await response.json();
      if (!response.ok) {
        setMessage(data.error || "Billing request failed.");
        return;
      }
      if (data.url) {
        window.location.assign(data.url);
        return;
      }
      const root = "/api/teams/" + teamId;
      await Promise.all([
        mutate(root + "/billing/plan"),
        mutate(root + "/billing/plan?withDiscount=true"),
        mutate(root + "/limits"),
        mutate("/api/teams"),
      ]);
      setMessage("Billing status refreshed.");
      setConfirm(false);
    } catch {
      setMessage("Unable to reach billing. Try again.");
    } finally {
      setAction("");
    }
  }

  if (error || planError)
    return (
      <p role="alert">
        Could not load workspace usage. Refresh the page to retry.
      </p>
    );
  if (!limits || loading) return <p role="status">Loading workspace usage…</p>;
  const current = plan === "business" ? "agency" : plan;
  const full = resources.filter(
    (key) => limits[key] !== 0 && !hasCapacity(limits.usage[key], limits[key]),
  );
  const pending = razorpay?.status === "created";
  return (
    <div className="space-y-6">
      <section className="rounded-xl border p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-semibold">
            Workspace usage{" "}
            <span className="ml-2 rounded-md bg-muted px-2 py-1 text-xs font-medium">
              {current === "agency" ? "Agency" : planName}
            </span>
          </h2>
          {!compare && (
            <Link
              href="/settings/billing/upgrade"
              className="text-sm font-medium underline underline-offset-4"
            >
              Compare plans
            </Link>
          )}
        </div>
        <dl className="mt-5 grid gap-x-6 gap-y-4 sm:grid-cols-2 xl:grid-cols-3">
          {resources.map((key) => {
            const limit = limits[key],
              used = limits.usage[key];
            const available = hasCapacity(used, limit);
            return (
              <div key={key} className="text-sm">
                <div className="flex items-center justify-between gap-2">
                  <dt className="first-letter:uppercase">
                    {resourceNames[key]}
                  </dt>
                  <dd className="tabular-nums">
                    {used} / {limit ?? "Unlimited"}
                  </dd>
                </div>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
                  <div
                    className={
                      "h-full rounded-full " +
                      (available ? "bg-blue-600" : "bg-amber-600")
                    }
                    style={{
                      width:
                        (limit ? Math.min(100, (100 * used) / limit) : 0) + "%",
                    }}
                  />
                </div>
              </div>
            );
          })}
        </dl>
        <p className="mt-4 text-xs text-muted-foreground">
          Seats include unexpired invitations. Deleted links free up space.
        </p>
        {!!full.length && (
          <div
            role="status"
            className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-100"
          >
            You’ve reached the limit for{" "}
            {full.map((key) => resourceNames[key]).join(", ")}. Free up space or{" "}
            {compare ? (
              "choose a larger plan."
            ) : (
              <Link className="underline" href="/settings/billing/upgrade">
                upgrade your plan.
              </Link>
            )}
          </div>
        )}
      </section>

      {compare && (
        <>
          <header>
            <h2 className="text-xl font-semibold">Choose a plan</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Standard limits per workspace. Agency includes the Business
              feature set.
            </p>
          </header>
          <div className="grid gap-4 md:grid-cols-3">
            {plans.map((item) => {
              const selected = item.id === current;
              const tier = item.id;
              const checkout =
                tier !== "free" &&
                razorpayEnabled &&
                canManageBilling &&
                originalPlan === "free" &&
                !isTrial &&
                (!razorpay || (pending && razorpay.tier === tier));
              return (
                <section
                  key={tier}
                  className={
                    "flex flex-col gap-5 rounded-xl border p-5 " +
                    (selected ? "border-blue-500" : "")
                  }
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-lg font-semibold">{item.name}</h3>
                    {selected && (
                      <span className="rounded-md bg-blue-50 px-2 py-1 text-xs font-medium text-blue-800">
                        Current
                      </span>
                    )}
                  </div>
                  <ul className="flex-1 space-y-2 text-sm">
                    {resources.map((key) => (
                      <li key={key} className="flex items-center gap-2">
                        {item.limits[key] !== 0 ? (
                          <Check aria-hidden className="size-4 text-blue-600" />
                        ) : (
                          <span
                            aria-hidden
                            className="w-4 text-center text-muted-foreground"
                          >
                            –
                          </span>
                        )}
                        {item.limits[key] ?? "Unlimited"}{" "}
                        {item.limits[key] === 1 ? "seat" : resourceNames[key]}
                      </li>
                    ))}
                  </ul>
                  {checkout ? (
                    <Button
                      loading={action === tier}
                      disabled={!!action}
                      onClick={() => update("checkout", tier)}
                    >
                      {pending ? "Resume checkout" : "Choose " + item.name}
                      <ArrowUpRight />
                    </Button>
                  ) : (
                    !selected &&
                    tier !== "free" &&
                    supportEmail &&
                    !razorpay && (
                      <Button variant="outline" asChild>
                        <a
                          href={
                            "mailto:" +
                            supportEmail +
                            "?subject=" +
                            encodeURIComponent(item.name + " plan enquiry")
                          }
                        >
                          Contact billing
                        </a>
                      </Button>
                    )
                  )}
                </section>
              );
            })}
          </div>
          {!canManageBilling ? (
            <p className="text-sm">
              Ask a workspace administrator to change plans.
            </p>
          ) : !razorpayEnabled ||
            isTrial ||
            (current !== "free" && !razorpay) ? (
            <p className="text-sm text-muted-foreground">
              Contact your billing administrator to change this workspace’s
              subscription.
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">
              Review the monthly price and renewal terms on Razorpay before
              confirming payment. Return here to check your plan.
            </p>
          )}
          {razorpay && (
            <div className="space-y-3 rounded-xl border p-5">
              <h3 className="font-medium">
                Razorpay · {razorpay.tier === "agency" ? "Agency" : "Pro"}
              </h3>
              <p className="text-sm">
                {razorpay.refunded
                  ? "This billing period was refunded. Your workspace is on Free."
                  : razorpay.cancelAtEnd
                    ? "Renewal cancelled. Access continues until the end of the billing cycle."
                    : pending
                      ? "Checkout started. Complete payment or cancel the pending checkout to choose a different plan."
                      : "Subscription status is " + razorpay.status + "."}
              </p>
              {canManageBilling && razorpayEnabled && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    loading={action === "refresh"}
                    disabled={!!action}
                    onClick={() => update("refresh")}
                  >
                    Refresh status
                  </Button>
                  {!razorpay.cancelAtEnd &&
                    (confirm ? (
                      <>
                        <Button
                          size="sm"
                          variant="destructive"
                          loading={action === "cancel"}
                          disabled={!!action}
                          onClick={() => update("cancel")}
                        >
                          Confirm cancellation
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={!!action}
                          onClick={() => setConfirm(false)}
                        >
                          Keep plan
                        </Button>
                      </>
                    ) : (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={!!action}
                        onClick={() => setConfirm(true)}
                      >
                        {pending ? "Cancel checkout" : "Cancel renewal"}
                      </Button>
                    ))}
                </div>
              )}
            </div>
          )}
          {message && (
            <p role="status" className="text-sm">
              {message}
            </p>
          )}
        </>
      )}
    </div>
  );
}
