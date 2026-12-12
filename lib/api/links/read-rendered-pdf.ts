// Reject a proxy error page or a truncated response before recording a download.
export async function readRenderedPdf(response: Response) {
  const pdf = Buffer.from(await response.arrayBuffer());
  if (
    !pdf.subarray(0, 5).equals(Buffer.from("%PDF-")) ||
    !pdf.subarray(-1024).includes("%%EOF")
  ) {
    return null;
  }
  return pdf;
}
