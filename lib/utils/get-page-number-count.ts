import { PDF, SecurityError } from "@libpdf/core";

import { parseWorkbook } from "@/lib/sheet/parse-workbook";

export const getPagesCount = async (arrayBuffer: ArrayBuffer) => {
  try {
    const bytes = new Uint8Array(arrayBuffer);
    const pdf = await PDF.load(bytes);
    return pdf.getPageCount();
  } catch (error) {
    if (error instanceof SecurityError) {
      console.warn("PDF is password-protected, cannot determine page count");
    } else {
      console.error("Error getting PDF page count:", error);
    }
    return 1; // Assuming at least one page if we can't determine
  }
};

export async function getSheetsCount(
  arrayBuffer: ArrayBuffer,
): Promise<number> {
  return (await parseWorkbook(arrayBuffer)).length || 1;
}
