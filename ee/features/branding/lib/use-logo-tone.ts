import { type SyntheticEvent, useEffect, useState } from "react";

function readLogoTone(image: HTMLImageElement): "dark" | "light" | null {
  // Display the image normally even when its origin does not allow pixel access.
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 32;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(image, 0, 0, 32, 32);
    const pixels = context.getImageData(0, 0, 32, 32).data;
    let luminance = 0;
    let weight = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      const alpha = pixels[i + 3] / 255;
      luminance +=
        (0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2]) *
        alpha;
      weight += alpha;
    }
    return weight > 0 && luminance / weight > 182 ? "light" : "dark";
  } catch {
    return null;
  }
}

export function useLogoTone(src: string) {
  const [signal, setSignal] = useState<{
    src: string;
    tone: "dark" | "light" | null;
  }>({ src, tone: null });
  const [failedCors, setFailedCors] = useState<string | null>(null);
  useEffect(() => {
    setFailedCors(null);
  }, [src]);
  return {
    tone: signal.src === src ? signal.tone : null,
    imgProps: {
      crossOrigin: failedCors === src ? undefined : ("anonymous" as const),
      onLoad: (event: SyntheticEvent<HTMLImageElement>) => {
        setSignal({ src, tone: readLogoTone(event.currentTarget) });
      },
      onError: () => {
        if (failedCors !== src) setFailedCors(src);
      },
    },
  };
}
