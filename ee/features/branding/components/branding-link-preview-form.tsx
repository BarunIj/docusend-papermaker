import { useId } from "react";

import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";

import { BrandingSocialPreviewReadonly } from "./branding-social-preview-readonly";

export function BrandingLinkPreviewForm({
  enabled,
  onEnabledChange,
  title,
  onTitleChange,
  description,
  onDescriptionChange,
  imageUrl,
  onImageChange,
  faviconUrl,
  onFaviconChange,
  inheritanceHint,
}: {
  enabled: boolean;
  onEnabledChange: (value: boolean) => void;
  title: string;
  onTitleChange: (value: string) => void;
  description: string;
  onDescriptionChange: (value: string) => void;
  imageUrl: string | null;
  onImageChange: (value: string) => void;
  faviconUrl: string | null;
  onFaviconChange: (value: string) => void;
  inheritanceHint?: string;
}) {
  const switchId = useId();
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={switchId} className="text-sm font-medium">
          Custom link preview
        </label>
        <Switch
          id={switchId}
          checked={enabled}
          onCheckedChange={onEnabledChange}
        />
      </div>
      {inheritanceHint && (
        <p className="text-xs text-muted-foreground">{inheritanceHint}</p>
      )}
      {enabled && (
        <div className="space-y-3">
          <label className="grid gap-1 text-sm">
            Title
            <Input
              maxLength={200}
              value={title}
              onChange={(e) => onTitleChange(e.target.value)}
            />
          </label>
          <label className="grid gap-1 text-sm">
            Description
            <Textarea
              maxLength={500}
              value={description}
              onChange={(e) => onDescriptionChange(e.target.value)}
            />
          </label>
          <label className="grid gap-1 text-sm">
            Image URL
            <Input
              value={imageUrl ?? ""}
              maxLength={8192}
              onChange={(e) => onImageChange(e.target.value)}
              placeholder="https://…"
            />
          </label>
          <label className="grid gap-1 text-sm">
            Favicon URL
            <Input
              value={faviconUrl ?? ""}
              maxLength={8192}
              onChange={(e) => onFaviconChange(e.target.value)}
              placeholder="https://…"
            />
          </label>
          <BrandingSocialPreviewReadonly
            title={title}
            description={description}
            image={imageUrl}
            favicon={faviconUrl}
          />
        </div>
      )}
    </div>
  );
}
