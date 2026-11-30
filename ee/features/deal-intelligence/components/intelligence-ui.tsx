import { type ReactNode } from "react";

import { Button } from "@/components/ui/button";

export const fieldClass =
  "min-h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

export async function intelligenceRequest<T>(
  url: string,
  body?: Record<string, unknown>,
): Promise<T> {
  const response = await fetch(url, {
    method: body ? "POST" : "GET",
    credentials: "same-origin",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message =
      typeof data.error === "string"
        ? data.error
        : typeof data.message === "string"
          ? data.message
          : response.status === 403
            ? "You do not have permission to access this workspace."
            : "The request could not be completed. Please try again.";
    throw new Error(message);
  }
  return data as T;
}

export function Panel({
  title,
  description,
  children,
  action,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <section className="min-w-0 rounded-xl border border-border bg-background p-4 shadow-sm sm:p-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold tracking-tight">{title}</h2>
          {description && (
            <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
              {description}
            </p>
          )}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Stat({
  label,
  value,
  description,
}: {
  label: string;
  value: ReactNode;
  description?: string;
}) {
  return (
    <div className="rounded-xl border border-border bg-background p-4">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <p className="mt-2 text-3xl font-semibold tabular-nums tracking-tight">
        {value}
      </p>
      {description && (
        <p className="mt-1 text-xs text-muted-foreground">{description}</p>
      )}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
      {children}
    </p>
  );
}

export function ErrorNotice({
  error,
  retry,
}: {
  error: Error | string;
  retry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive"
    >
      <p>{typeof error === "string" ? error : error.message}</p>
      {retry && (
        <Button variant="outline" size="sm" onClick={retry}>
          Retry
        </Button>
      )}
    </div>
  );
}

export function LoadingState() {
  return (
    <div role="status" aria-live="polite" className="space-y-4">
      <span className="text-sm text-muted-foreground">Loading workspace…</span>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {[0, 1, 2, 3].map((key) => (
          <div key={key} className="h-28 animate-pulse rounded-xl bg-muted" />
        ))}
      </div>
    </div>
  );
}

export function Pill({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex rounded-full border bg-muted/50 px-2 py-0.5 text-xs font-medium">
      {children}
    </span>
  );
}

export function Score({ value }: { value: number | null | undefined }) {
  const score =
    typeof value === "number" && Number.isFinite(value)
      ? Math.max(0, Math.min(100, value))
      : null;
  return (
    <div className="flex min-w-24 items-center gap-2">
      <div
        role="meter"
        aria-label="Engagement score"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={score ?? undefined}
        aria-valuetext={score === null ? "Insufficient data" : undefined}
        className="h-1.5 w-16 overflow-hidden rounded-full bg-muted"
      >
        <div
          className="h-full rounded-full bg-emerald-600 dark:bg-emerald-400"
          style={{ width: `${score ?? 0}%` }}
        />
      </div>
      <span className="text-sm font-medium tabular-nums">
        {score === null ? "—" : Math.round(score)}
      </span>
    </div>
  );
}

export function formatDate(value?: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : date.toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
}

export function SectionTabs({
  value,
  tabs,
  onChange,
}: {
  value: string;
  tabs: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <nav
      aria-label="Workspace sections"
      className="flex flex-wrap gap-1 border-b pb-3"
    >
      {tabs.map((tab) => (
        <Button
          key={tab.value}
          size="sm"
          variant={value === tab.value ? "secondary" : "ghost"}
          aria-current={value === tab.value ? "page" : undefined}
          onClick={() => onChange(tab.value)}
        >
          {tab.label}
        </Button>
      ))}
    </nav>
  );
}
