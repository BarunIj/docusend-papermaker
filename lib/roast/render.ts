import {
  JPEG_PREFIX,
  MAX_PAGES,
  MAX_PDF_MB,
  MAX_PREVIEW_EDGE,
  MAX_PREVIEW_LENGTH,
} from "./review";

export function validateFile(file: File) {
  if (
    !/\.pdf$/i.test(file.name) ||
    (file.type && file.type !== "application/pdf") ||
    !file.size
  ) {
    throw new Error("Choose a non-empty PDF file.");
  }
  if (file.size > MAX_PDF_MB * 1024 * 1024) {
    throw new Error(`Choose a PDF up to ${MAX_PDF_MB} MB.`);
  }
}

function encodePreview(canvas: HTMLCanvasElement) {
  for (const quality of [0.84, 0.65, 0.45, 0.3]) {
    const url = canvas.toDataURL("image/jpeg", quality);
    if (url.startsWith(JPEG_PREFIX) && url.length <= MAX_PREVIEW_LENGTH)
      return url;
  }
  // Dense or photographic pages may still exceed the per-page budget.
  const small = document.createElement("canvas");
  small.width = Math.max(1, Math.floor(canvas.width / 2));
  small.height = Math.max(1, Math.floor(canvas.height / 2));
  const context = small.getContext("2d");
  if (!context) throw new Error("This browser cannot preview PDF pages.");
  context.drawImage(canvas, 0, 0, small.width, small.height);
  const url = small.toDataURL("image/jpeg", 0.5);
  if (!url.startsWith(JPEG_PREFIX) || url.length > MAX_PREVIEW_LENGTH) {
    throw new Error("A page is too complex to preview. Try a smaller PDF.");
  }
  return url;
}

// Render locally so even scans and charts are reviewable without uploading a source file.
export async function renderPages(
  file: File,
  onProgress: (status: string) => void,
) {
  validateFile(file);
  const { pdfjs } = await import("react-pdf");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    "pdfjs-dist/build/pdf.worker.min.js",
    import.meta.url,
  ).toString();
  const data = await file.arrayBuffer();
  const task = pdfjs.getDocument({ data, isEvalSupported: false });
  const canvas = document.createElement("canvas");
  try {
    const pdf = await task.promise.catch(() => {
      throw new Error(
        "This PDF could not be opened. Check that it is valid and unlocked.",
      );
    });
    if (!pdf.numPages || pdf.numPages > MAX_PAGES) {
      throw new Error(`Choose a PDF with 1 to ${MAX_PAGES} pages.`);
    }

    const canvasContext = canvas.getContext("2d");
    if (!canvasContext)
      throw new Error("This browser cannot preview PDF pages.");
    const pages: string[] = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      onProgress(`Preparing page ${n} of ${pdf.numPages}…`);
      const page = await pdf.getPage(n);
      const { width, height } = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({
        scale: MAX_PREVIEW_EDGE / Math.max(width, height),
      });
      canvas.width = Math.min(MAX_PREVIEW_EDGE, Math.ceil(viewport.width));
      canvas.height = Math.min(MAX_PREVIEW_EDGE, Math.ceil(viewport.height));
      await page.render({ canvasContext, viewport }).promise;
      pages.push(encodePreview(canvas));
      page.cleanup();
    }
    return pages;
  } finally {
    canvas.width = 0;
    await task.destroy();
  }
}
