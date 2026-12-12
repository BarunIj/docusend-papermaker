import { createDocument } from "@/lib/documents/create-document";
import { putFile } from "@/lib/files/put-file";
import { constructLinkUrl } from "@/lib/utils/link-url";

export async function createReviewLink(
  file: File,
  teamId: string,
  pageCount: number,
) {
  const { type, data, fileSize } = await putFile({ file, teamId });
  if (!type || !data) throw new Error("Upload failed.");

  const response = await createDocument({
    teamId,
    createLink: true,
    numPages: pageCount,
    documentData: {
      name: file.name,
      key: data,
      storageType: type,
      contentType: "application/pdf",
      supportedFileType: "pdf",
      fileSize,
    },
  });
  const document = await response.json();
  const link = document.links?.[0];
  if (!document.id || !link?.id) throw new Error("Missing document or link.");

  return {
    url: constructLinkUrl(link),
    analytics: `/documents/${document.id}`,
  };
}
