import { parsePageId } from "notion-utils";

import notion from "@/lib/notion";
import {
  addSignedUrls,
  fetchMissingPageReferences,
  normalizeRecordMap,
} from "@/lib/notion/utils";

export async function getNotionViewerData(file: string) {
  const mode = new URL(file).searchParams.get("mode");
  const theme = mode === "dark" || mode === "light" ? mode : null;
  const pageId = parsePageId(file, { uuid: false });
  if (!pageId) throw new Error("This Notion page is not available.");

  const recordMap = await notion.getPage(pageId, { signFileUrls: false });
  await fetchMissingPageReferences(recordMap);
  normalizeRecordMap(recordMap);
  await addSignedUrls({ recordMap });
  return { rootNotionPageId: null, recordMap, theme };
}
