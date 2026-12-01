import { useEffect, useState } from "react";

const defaults = {
  brandLogo: "",
  hideLogo: "0",
  brandColor: "#000000",
  accentColor: "#ffffff",
  brandBanner: "",
  accentButtonColor: "",
  applyAccentColorToDataroomView: "0",
  cardLayout: "LIST",
  showFolderTree: "1",
  ctaLabel: "",
  ctaUrl: "",
  viewerHeaderStyle: "DEFAULT",
  hideFolderIconsInMain: "0",
  welcomeMessage: "",
};

export const BRANDING_PREVIEW_EVENT = "papermark:branding-preview";

function readPreview(input: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(defaults).map(([key, fallback]) => {
      const value = input[key];
      if (typeof value !== "string" || value.length > 8192)
        return [key, fallback];
      if (
        key.toLowerCase().endsWith("color") &&
        value !== "" &&
        !/^#[0-9a-f]{3,8}$/i.test(value)
      )
        return [key, fallback];
      return [key, value];
    }),
  ) as typeof defaults;
}

export function useBrandingPreviewParams() {
  const [params, setParams] = useState(defaults);
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (
        event.origin !== window.location.origin ||
        event.source !== window.parent
      )
        return;
      if (
        event.data?.type !== BRANDING_PREVIEW_EVENT ||
        !event.data.params ||
        typeof event.data.params !== "object"
      )
        return;
      setParams(readPreview(event.data.params));
    };
    window.addEventListener("message", onMessage);
    setParams(
      readPreview(
        Object.fromEntries(new URLSearchParams(window.location.search)),
      ),
    );
    return () => window.removeEventListener("message", onMessage);
  }, []);
  return params;
}
