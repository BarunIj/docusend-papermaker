import type { DocumentVersion } from "@prisma/client";
import { createHash } from "node:crypto";
import { open, realpath } from "node:fs/promises";
import { resolve, sep } from "node:path";

import { getFile } from "@/lib/files/get-file";

import { OperationError } from "./endpoint";

export const versionFields = {
  id: true,
  versionNumber: true,
  file: true,
  storageType: true,
  isPrimary: true,
  type: true,
  updatedAt: true,
} as const;
type Source = Pick<DocumentVersion, keyof typeof versionFields>;
const limit = 8 * 1024 * 1024;
function invalid(): never {
  throw new OperationError(422, "UNREADABLE_SOURCE");
}
export function digest(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}
export async function bytes(teamId: string, v: Source) {
  const key = v.file,
    root = process.env.WORKSPACE_PRIVATE_DOCUMENT_ROOT;
  try {
    if (v.storageType === "S3_PATH") {
      if (
        !key.startsWith(teamId + "/") ||
        !key
          .split("/")
          .every((s) => s !== "." && s !== ".." && /^[a-zA-Z0-9_. -]+$/.test(s))
      )
        return invalid();
      // Private filesystem mounts use the same tenant object keys as S3.
      if (root) {
        const base = await realpath(root),
          name = await realpath(resolve(base, key));
        if (!name.startsWith(base + sep + teamId + sep)) return invalid();
        const handle = await open(name, "r");
        try {
          const stat = await handle.stat();
          if (!stat.isFile() || stat.size > limit) return invalid();
          return await handle.readFile();
        } finally {
          await handle.close();
        }
      }
    } else {
      const u = new URL(key);
      if (
        u.protocol !== "https:" ||
        u.port ||
        u.password ||
        u.username ||
        !u.hostname.endsWith(".blob.vercel-storage.com") ||
        !u.pathname.startsWith("/" + teamId + "/")
      )
        return invalid();
    }
    const url = await getFile({
      type: v.storageType,
      data: key,
      isDownload: true,
    });
    const r = await fetch(url, {
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(2000),
    });
    if (!r.ok || !r.body) return invalid();
    const stream = r.body.getReader(),
      chunks: Uint8Array[] = [];
    let n = 0;
    try {
      while (true) {
        const p = await stream.read();
        if (p.done) break;
        if ((n += p.value.length) > limit) return invalid();
        chunks.push(p.value);
      }
      return Buffer.concat(chunks);
    } finally {
      await stream.cancel();
    }
  } catch {
    return invalid();
  }
}
export type Line = { text: string; page: number; box: number[] };
export type Surface = {
  width: number;
  height: number;
  lines: Line[];
  image: string;
  pixels: Uint8ClampedArray;
  stride: number;
};
export async function pdfPages(
  input: Buffer,
  render = false,
  cap = 32,
): Promise<Surface[]> {
  if (input.subarray(0, 5).toString() !== "%PDF-") return invalid();
  // Keep Node’s native ESM resolution. The module locates its adjacent WASM
  // file via import.meta.url and performs top-level asynchronous initialization.
  const mupdf = await import(/* webpackIgnore: true */ "mupdf");
  try {
    const pdf = new mupdf.PDFDocument(input);
    try {
      const count = pdf.countPages();
      if (!count || count > cap || pdf.needsPassword()) return invalid();
      const result: Surface[] = [];
      let size = 0;
      for (let i = 0; i < count; i++) {
        const page = pdf.loadPage(i);
        try {
          const [x, y, x2, y2] = page.getBounds(),
            width = Number((x2 - x).toFixed(3)),
            height = Number((y2 - y).toFixed(3));
          if (!(width > 1 && height > 1 && width < 10000 && height < 10000))
            return invalid();
          const lines: Line[] = [],
            text = page.toStructuredText();
          try {
            let value = "",
              box: number[] = [];
            text.walk({
              beginLine: ([a, b, c, d]) => {
                value = "";
                box = [a - x, b - y, c - a, d - b].map((v) =>
                  Number(v.toFixed(3)),
                );
              },
              onChar: (c) => {
                if (++size > 80000) invalid();
                value += c;
              },
              endLine: () => {
                if (value.trim())
                  lines.push({ text: value.trim(), box, page: i + 1 });
              },
            });
          } finally {
            text.destroy();
          }
          const s: Surface = {
            width,
            height,
            lines,
            image: "",
            pixels: new Uint8ClampedArray(),
            stride: 0,
          };
          if (render) {
            const ratio = 416 / Math.max(width, height);
            const pix = page.toPixmap(
              mupdf.Matrix.scale(ratio, ratio),
              mupdf.ColorSpace.DeviceRGB,
              false,
              true,
            );
            try {
              s.image =
                "data:image/png;base64," +
                Buffer.from(pix.asPNG()).toString("base64");
              s.pixels = pix.getPixels().slice();
              s.stride = pix.getWidth() * 3;
            } finally {
              pix.destroy();
            }
          }
          result.push(s);
        } finally {
          page.destroy();
        }
      }
      return result;
    } finally {
      pdf.destroy();
    }
  } catch {
    return invalid();
  }
}
