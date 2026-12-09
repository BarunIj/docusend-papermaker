import type { ReactNode } from "react";

export function CollapsibleBrandingSection({
  children,
  title,
  defaultOpen,
}: {
  children: ReactNode;
  title: string;
  defaultOpen?: boolean;
}) {
  return (
    <details open={defaultOpen} className="rounded-lg border">
      <summary className="cursor-pointer px-4 py-3 text-sm font-semibold">
        {title}
      </summary>
      <div className="px-4 pb-4">{children}</div>
    </details>
  );
}
