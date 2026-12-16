import { isIP } from "node:net";

import { WatermarkConfig, WatermarkConfigSchema } from "@/lib/types";

export function createForensicWatermark(
  address: string | null | undefined,
  time = new Date(),
): string {
  const ip = address?.trim();
  return `IP: ${ip && isIP(ip) ? ip : "unavailable"} | UTC: ${time.toISOString()}`;
}

export function getDownloadWatermark(
  link: {
    enableWatermark: boolean | null;
    watermarkConfig: unknown;
    enableScreenshotProtection: boolean | null;
  },
  address: string,
  viewedAt: Date,
): WatermarkConfig | undefined {
  const configured =
    link.enableWatermark && link.watermarkConfig != null
      ? WatermarkConfigSchema.parse(link.watermarkConfig)
      : undefined;

  if (!link.enableScreenshotProtection) return configured;

  const stamp = createForensicWatermark(address, viewedAt);
  if (configured) {
    return {
      ...configured,
      text: `${stamp} | ${configured.text}`,
      opacity: Math.max(0.25, configured.opacity),
    };
  }

  return {
    text: stamp,
    isTiled: true,
    position: "middle-center",
    rotation: 30,
    color: "#222222",
    fontSize: 24,
    opacity: 0.35,
  };
}
