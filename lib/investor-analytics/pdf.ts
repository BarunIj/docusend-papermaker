// Older uploads can identify a PDF only by its MIME type. Collection and
// report discovery must agree on which current versions are eligible.
export const primaryPdfVersion = {
  isPrimary: true,
  OR: [{ type: "pdf" }, { contentType: "application/pdf" }],
};
