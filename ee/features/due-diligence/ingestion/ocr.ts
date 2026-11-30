import { execFile } from "node:child_process";

export const LOCAL_OCR_BINARY = "/usr/bin/tesseract";
export const MAX_OCR_PAGES = 5;
export const MAX_OCR_PIXELS = 2_000_000;

/** Local opt-in confirmed by the operator running this worker. */
export function isLocalOcrEnabled() {
  return process.env.DUE_DILIGENCE_LOCAL_OCR === "1";
}

export function ocrPng(png: Uint8Array, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  if (png.byteLength > 8_000_000)
    throw new Error("OCR image exceeds safe size");
  return new Promise((resolve, reject) => {
    const child = execFile(
      LOCAL_OCR_BINARY,
      ["stdin", "stdout", "-l", "eng", "--psm", "6"],
      {
        signal,
        timeout: 15_000,
        killSignal: "SIGKILL",
        maxBuffer: 64_000,
        encoding: "utf8",
        // The OCR process does not need application keys or network configuration.
        env: {
          NODE_ENV: "production",
          PATH: "/usr/bin:/bin",
          LANG: "C.UTF-8",
          OMP_THREAD_LIMIT: "1",
        },
      },
      (error, stdout) => {
        if (error) reject(new Error("Local OCR could not read the page"));
        else resolve(stdout.trim());
      },
    );
    // The child may exit before consuming stdin, for example when OCR is unavailable.
    child.stdin?.on("error", () => {});
    child.stdin?.end(png);
  });
}
