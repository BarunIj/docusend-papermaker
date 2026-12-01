import assert from "node:assert/strict";
import test from "node:test";

import { resolveBrandLogo } from "./brand-logo";
import { classifyDataroomBanner } from "./dataroom-banner";
import { inferDataroomViewerLayoutPreset } from "./dataroom-viewer-layout";
import { safeBrandMedia } from "./media-url";
import { resolvePublicLinkMeta } from "./resolve-public-link-meta";

test("only supported media URLs are rendered and an explicit logo opt-out wins", () => {
  assert.equal(safeBrandMedia("/_static/logo.png"), "/_static/logo.png");
  for (const unsafe of [
    "javascript:alert(1)",
    "//other.example/logo.png",
    "https://a:b@example.com",
    "/\\other.example/logo.png",
  ]) {
    assert.equal(safeBrandMedia(unsafe), null);
  }
  assert.deepEqual(
    resolveBrandLogo({ logo: "https://example.com/logo.png", hideLogo: true }),
    { kind: "none" },
  );
});

test("banner format detection recognizes supported videos and exact YouTube origins", () => {
  assert.equal(classifyDataroomBanner("no-banner").kind, "none");
  assert.equal(
    classifyDataroomBanner("https://example.com/intro.mp4?signature=test").kind,
    "video",
  );
  assert.equal(
    classifyDataroomBanner("https://youtu.be/dQw4w9WgXcQ").youtubeId,
    "dQw4w9WgXcQ",
  );
  assert.equal(
    classifyDataroomBanner("https://youtu.be.example.com/dQw4w9WgXcQ").kind,
    "image",
  );
});

test("link preview fields fall back to the next enabled brand, omitting unsafe URLs", () => {
  const meta = resolvePublicLinkMeta({
    link: {
      enableCustomMetatag: true,
      metaTitle: "Project",
      metaImage: "javascript:alert(1)",
      metaDescription: null,
      metaFavicon: null,
    },
    dataroomBrand: {
      customLinkPreviewEnabled: true,
      linkPreviewTitle: "Room",
      linkPreviewDescription: "Room description",
      linkPreviewImage: null,
      linkPreviewFavicon: null,
    },
    teamBrand: {
      customLinkPreviewEnabled: true,
      linkPreviewTitle: "Team",
      linkPreviewDescription: null,
      linkPreviewImage: "https://example.com/preview.png",
      linkPreviewFavicon: null,
    },
    defaultTitle: "Shared link",
  });
  assert.equal(meta.metaTitle, "Project");
  assert.equal(meta.metaDescription, "Room description");
  assert.equal(meta.metaImage, "https://example.com/preview.png");
  assert.equal(meta.metaFavicon, "/favicon.ico");
});

test("named room layouts are recognized only when the complete layout matches", () => {
  const layout = {
    cardLayout: "COMPACT" as const,
    showFolderTree: false,
    viewerHeaderStyle: "SPLIT" as const,
    hideFolderIconsInMain: true,
  };
  assert.equal(inferDataroomViewerLayoutPreset(layout), "MODERN");
  assert.equal(
    inferDataroomViewerLayoutPreset({ ...layout, showFolderTree: true }),
    "CUSTOM",
  );
});
