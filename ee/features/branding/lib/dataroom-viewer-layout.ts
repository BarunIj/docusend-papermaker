import { z } from "zod";

export const DataroomCardLayoutSchema = z.enum(["LIST", "GRID", "COMPACT"]);
export const DataroomViewerHeaderStyleSchema = z.enum([
  "DEFAULT",
  "SPLIT",
  "NOTION",
]);
export const DataroomViewerLayoutPresetSchema = z.enum([
  "STANDARD",
  "STRICT",
  "MODERN",
  "NOTION",
  "CUSTOM",
]);

export type DataroomCardLayout = z.infer<typeof DataroomCardLayoutSchema>;
export type DataroomViewerHeaderStyle = z.infer<
  typeof DataroomViewerHeaderStyleSchema
>;
export type DataroomViewerLayoutPreset = z.infer<
  typeof DataroomViewerLayoutPresetSchema
>;
export type DataroomLayoutCardId = Exclude<
  DataroomViewerLayoutPreset,
  "CUSTOM"
>;

export const CARD_LAYOUT_OPTIONS = [
  { value: "LIST", label: "List", description: "Detailed rows" },
  { value: "GRID", label: "Grid", description: "Document cards" },
  { value: "COMPACT", label: "Compact", description: "Dense rows" },
] as const;

type Layout = {
  cardLayout: DataroomCardLayout;
  showFolderTree: boolean;
  viewerHeaderStyle: DataroomViewerHeaderStyle;
  hideFolderIconsInMain: boolean;
};

const presets: Record<DataroomLayoutCardId, Layout> = {
  STANDARD: {
    cardLayout: "LIST",
    showFolderTree: true,
    viewerHeaderStyle: "DEFAULT",
    hideFolderIconsInMain: false,
  },
  STRICT: {
    cardLayout: "COMPACT",
    showFolderTree: false,
    viewerHeaderStyle: "DEFAULT",
    hideFolderIconsInMain: true,
  },
  MODERN: {
    cardLayout: "COMPACT",
    showFolderTree: false,
    viewerHeaderStyle: "SPLIT",
    hideFolderIconsInMain: true,
  },
  NOTION: {
    cardLayout: "GRID",
    showFolderTree: false,
    viewerHeaderStyle: "NOTION",
    hideFolderIconsInMain: false,
  },
};

export function inferDataroomViewerLayoutPreset(
  layout: Layout,
): DataroomViewerLayoutPreset {
  for (const key of Object.keys(presets) as DataroomLayoutCardId[]) {
    const preset = presets[key];
    if (
      layout.cardLayout === preset.cardLayout &&
      layout.showFolderTree === preset.showFolderTree &&
      layout.viewerHeaderStyle === preset.viewerHeaderStyle &&
      layout.hideFolderIconsInMain === preset.hideFolderIconsInMain
    )
      return key;
  }
  return "CUSTOM";
}

export function asDataroomCardLayout(value: unknown): DataroomCardLayout {
  const parsed = DataroomCardLayoutSchema.safeParse(value);
  return parsed.success ? parsed.data : "LIST";
}

export function asDataroomViewerHeaderStyle(
  value: unknown,
): DataroomViewerHeaderStyle {
  const parsed = DataroomViewerHeaderStyleSchema.safeParse(value);
  return parsed.success ? parsed.data : "DEFAULT";
}
