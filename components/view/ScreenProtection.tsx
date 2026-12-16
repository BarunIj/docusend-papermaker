import { useEffect, useState } from "react";

import { XOctagonIcon } from "lucide-react";
import { createPortal } from "react-dom";
import { useHotkeys } from "react-hotkeys-hook";

import { Button } from "@/components/ui/button";

const CAPTURE_SHORTCUTS = [
  "printscreen",
  "alt+printscreen",
  "meta+printscreen",
  "ctrl+printscreen",
  "shift+printscreen",
  "ctrl+alt+printscreen",
  "meta+shift+s",
  "meta+g",
  "meta+shift",
  "meta+shift+3",
  "meta+shift+4",
  "meta+shift+5",
  "meta+shift+4+space",
  "f12",
  "ctrl+shift+i",
  "meta+alt+i",
  "ctrl+shift+c",
  "meta+alt+c",
];

export function ScreenProtector({ forensicStamp }: { forensicStamp?: string }) {
  const [container, setContainer] = useState<Element | null>(null);
  const [pageHidden, setPageHidden] = useState(false);
  const [captureBlocked, setCaptureBlocked] = useState(false);

  useEffect(() => {
    const syncContainer = () =>
      setContainer(document.fullscreenElement ?? document.body);
    const hide = () => setPageHidden(true);
    const syncVisibility = () =>
      setPageHidden(document.hidden || !document.hasFocus());
    const onBlur = () => {
      // Focusing an embedded document can emit a window blur even though
      // focus is still inside this tab.
      if (
        document.activeElement instanceof HTMLIFrameElement &&
        document.hasFocus() &&
        !document.hidden
      ) {
        return;
      }
      hide();
    };
    const prevent = (event: Event) => event.preventDefault();
    const preventPrint = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "p") {
        prevent(event);
      }
    };

    syncContainer();
    syncVisibility();
    document.addEventListener("fullscreenchange", syncContainer);
    document.addEventListener("visibilitychange", syncVisibility);
    document.addEventListener("contextmenu", prevent, true);
    document.addEventListener("copy", prevent, true);
    document.addEventListener("cut", prevent, true);
    document.addEventListener("keydown", preventPrint, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", syncVisibility);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", syncVisibility);
    return () => {
      document.removeEventListener("fullscreenchange", syncContainer);
      document.removeEventListener("visibilitychange", syncVisibility);
      document.removeEventListener("contextmenu", prevent, true);
      document.removeEventListener("copy", prevent, true);
      document.removeEventListener("cut", prevent, true);
      document.removeEventListener("keydown", preventPrint, true);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", syncVisibility);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", syncVisibility);
    };
  }, []);

  // Some capture shortcuts are reported only on keyup.
  useHotkeys(
    CAPTURE_SHORTCUTS,
    (event) => {
      setCaptureBlocked(true);
      event.preventDefault();
      event.stopPropagation();
    },
    {
      preventDefault: true,
      enableOnFormTags: true,
      enableOnContentEditable: true,
      keyup: true,
      keydown: true,
    },
  );

  if (!container) return null;

  return createPortal(
    <>
      <style>{"@media print { body { display: none !important; } }"}</style>
      {pageHidden ? (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-[100] bg-black"
        />
      ) : captureBlocked ? (
        <div
          role="alert"
          className="fixed inset-0 z-[100] flex items-center justify-center bg-background"
        >
          <div className="flex flex-col items-center gap-4 p-4">
            <p className="flex items-center gap-2 text-sm text-destructive">
              <XOctagonIcon aria-hidden="true" className="size-5" />
              Screen capture shortcut detected.
            </p>
            <Button size="sm" onClick={() => setCaptureBlocked(false)}>
              Back to document
            </Button>
          </div>
        </div>
      ) : forensicStamp ? (
        <p
          aria-hidden="true"
          className="pointer-events-none fixed bottom-3 right-3 z-[90] max-w-[calc(100%-1.5rem)] select-none rounded bg-black/70 px-2 py-1 text-xs text-white"
        >
          {forensicStamp}
        </p>
      ) : null}
    </>,
    container,
  );
}
