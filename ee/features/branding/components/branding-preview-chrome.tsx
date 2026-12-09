import { useEffect, useRef, useState } from "react";

import { BRANDING_PREVIEW_EVENT } from "../lib/use-branding-preview-params";

const previewPaths = [
  "/nav_ppreview_demo",
  "/room_ppreview_demo",
  "/entrance_ppreview_demo",
];

export function BrandingPreviewChrome({
  name,
  basePath,
  urlLabel,
  params,
}: {
  name: string;
  basePath: string;
  urlLabel: string;
  params: Record<string, string>;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [initialParams] = useState(() =>
    new URLSearchParams(params).toString(),
  );
  function sync() {
    frame.current?.contentWindow?.postMessage(
      { type: BRANDING_PREVIEW_EVENT, params },
      window.location.origin,
    );
  }
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    el.contentWindow?.postMessage(
      { type: BRANDING_PREVIEW_EVENT, params },
      window.location.origin,
    );
  }, [params]);
  if (!previewPaths.includes(basePath)) return null;
  return (
    <div className="flex min-h-[460px] flex-col overflow-hidden rounded-xl border bg-background">
      <div className="border-b bg-muted px-4 py-2 text-xs text-muted-foreground">
        {urlLabel}
      </div>
      <iframe
        ref={frame}
        title={name.replaceAll("-", " ") + " preview"}
        className="min-h-[420px] w-full flex-1"
        src={basePath + "?" + initialParams}
        onLoad={sync}
        referrerPolicy="same-origin"
      />
    </div>
  );
}
