import { safeBrandMedia } from "../lib/media-url";

export function BrandingSocialPreviewReadonly({
  title,
  description,
  image,
  favicon,
}: {
  title?: string | null;
  description?: string | null;
  image?: string | null;
  favicon?: string | null;
}) {
  const imageSrc = safeBrandMedia(image, { preview: true });
  const iconSrc = safeBrandMedia(favicon, { preview: true });
  return (
    <div className="w-full overflow-hidden rounded-lg border bg-background">
      {imageSrc && (
        <img
          src={imageSrc}
          alt="Link preview"
          className="aspect-video w-full object-cover"
          referrerPolicy="no-referrer"
        />
      )}
      <div className="space-y-1 p-4">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {iconSrc && (
            <img
              src={iconSrc}
              alt=""
              className="size-4 object-contain"
              referrerPolicy="no-referrer"
            />
          )}
          <span>Papermark</span>
        </div>
        <p className="break-words text-sm font-semibold">
          {title || "Shared document"}
        </p>
        <p className="break-words text-xs text-muted-foreground">
          {description || "Open the link to view the document."}
        </p>
      </div>
    </div>
  );
}
