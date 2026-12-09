import { type ReactNode, useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import { classifyDataroomBanner } from "../lib/dataroom-banner";

export function BannerEditor({
  banner,
  setBanner,
  setBannerBlobUrl,
  sizeHint,
  defaultBannerImage,
  dropZone,
  onUrlApplied,
}: {
  banner: string | null;
  setBanner: (value: string | null) => void;
  setBannerBlobUrl: (value: string | null) => void;
  sizeHint: string;
  defaultBannerImage?: string;
  dropZone: ReactNode;
  onUrlApplied?: () => void;
}) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState(false);
  const inputId = useId();
  function apply() {
    const source = classifyDataroomBanner(url);
    if (source.kind === "none" || !source.src.startsWith("https://")) {
      setError(true);
      return;
    }
    setBannerBlobUrl(null);
    setBanner(source.src);
    setUrl("");
    setError(false);
    onUrlApplied?.();
  }
  return (
    <div className="space-y-3">
      {dropZone}
      <p className="text-xs text-muted-foreground">{sizeHint}</p>
      <label className="block text-sm font-medium" htmlFor={inputId}>
        Banner URL
      </label>
      <div className="flex gap-2">
        <Input
          id={inputId}
          aria-invalid={error}
          value={url}
          placeholder="https://…"
          onChange={(e) => {
            setUrl(e.target.value);
            setError(false);
          }}
        />
        <Button
          variant="outline"
          type="button"
          onClick={apply}
          disabled={!url.trim()}
        >
          Apply
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          Enter an HTTPS image, video, or YouTube URL.
        </p>
      )}
      {banner && defaultBannerImage && banner !== defaultBannerImage && (
        <Button
          type="button"
          variant="link"
          className="px-0"
          onClick={() => {
            setBanner(defaultBannerImage);
            setBannerBlobUrl(null);
          }}
        >
          Use default banner
        </Button>
      )}
    </div>
  );
}
