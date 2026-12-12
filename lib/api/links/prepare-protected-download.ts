import type { WatermarkConfig } from "@/lib/types";
import type { ViewerData } from "@/lib/utils/watermark-pdf";

import {
  DOWNLOAD_SETUP_ERROR,
  allowedSourceUrl,
  annotationService,
} from "./download-protection";

type Result = { pdf: Buffer } | { status: number; error: string };

export async function prepareProtectedDownload(options: {
  url: string;
  fileType: "image" | "pdf";
  numPages: number | null;
  watermarkConfig: WatermarkConfig;
  originalFileName: string;
  viewerData: ViewerData;
}): Promise<Result> {
  const service = annotationService();
  if (!service || !allowedSourceUrl(options.url, service.hosts)) {
    return { status: 503, error: DOWNLOAD_SETUP_ERROR };
  }
  const failed = "Could not prepare the protected download.";
  try {
    const response = await fetch(service.url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(280_000),
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${service.key}`,
      },
      body: JSON.stringify({
        ...options,
        numPages: options.fileType === "image" ? 1 : options.numPages,
        flatten: true,
      }),
    });
    if (!response.ok) {
      return {
        status:
          response.status >= 400 && response.status <= 599
            ? response.status
            : 502,
        error: failed,
      };
    }
    const pdf = Buffer.from(await response.arrayBuffer());
    // A proxy error page or an interrupted response is not a completed render.
    if (
      pdf.subarray(0, 5).toString("ascii") !== "%PDF-" ||
      !pdf.subarray(-1024).includes("%%EOF")
    ) {
      return { status: 502, error: failed };
    }
    return { pdf };
  } catch (error) {
    return {
      status:
        error instanceof Error && error.name === "TimeoutError" ? 504 : 502,
      error: failed,
    };
  }
}
