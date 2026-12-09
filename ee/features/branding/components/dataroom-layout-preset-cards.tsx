import { cn } from "@/lib/utils";

import type {
  DataroomLayoutCardId,
  DataroomViewerLayoutPreset,
} from "../lib/dataroom-viewer-layout";

const options: {
  value: DataroomLayoutCardId;
  label: string;
  description: string;
}[] = [
  {
    value: "STANDARD",
    label: "Standard",
    description: "List with folder navigation",
  },
  {
    value: "STRICT",
    label: "Strict",
    description: "Compact list and minimal chrome",
  },
  {
    value: "MODERN",
    label: "Modern",
    description: "Split hero and compact content",
  },
  {
    value: "NOTION",
    label: "Notion",
    description: "Cover and grid of documents",
  },
];

export function DataroomLayoutPresetCards({
  selectedPreset,
  onSelect,
}: {
  selectedPreset: DataroomViewerLayoutPreset;
  onSelect: (value: DataroomLayoutCardId) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-2">
      {options.map(({ value, label, description }) => (
        <button
          key={value}
          type="button"
          aria-pressed={selectedPreset === value}
          onClick={() => onSelect(value)}
          className={cn(
            "rounded-lg border p-3 text-left transition hover:border-foreground/60",
            selectedPreset === value && "border-foreground bg-muted",
          )}
        >
          <span className="block text-sm font-semibold">{label}</span>
          <span className="text-xs text-muted-foreground">{description}</span>
        </button>
      ))}
    </div>
  );
}
