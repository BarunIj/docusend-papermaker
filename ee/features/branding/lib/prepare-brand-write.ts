import { z } from "zod";

import { validateRedirectUrl } from "@/lib/api/domains/validate-redirect-url";
import {
  teamPlanAllowsCustomWelcomeAndCta,
  teamPlanAllowsLayoutCustomization,
} from "@/lib/billing/team-plan-custom-messaging";
import { getFeatureFlags } from "@/lib/featureFlags";

import { NO_DATAROOM_BANNER } from "./dataroom-banner";
import {
  DataroomCardLayoutSchema,
  DataroomViewerHeaderStyleSchema,
  DataroomViewerLayoutPresetSchema,
} from "./dataroom-viewer-layout";
import { safeBrandMedia } from "./media-url";

const textField = (length: number) =>
  z
    .string()
    .trim()
    .max(length)
    .transform((value) => value || null)
    .nullable()
    .optional();
const color = z
  .string()
  .trim()
  .regex(/^#(?:[\da-f]{3}|[\da-f]{6})$/i)
  .nullable()
  .optional();
const media = (banner = false) =>
  textField(8192).refine(
    (value) =>
      !value ||
      (banner && value === NO_DATAROOM_BANNER) ||
      safeBrandMedia(value) !== null,
    "Use an HTTPS or local asset URL.",
  );

const brandingSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  logo: media(),
  hideLogo: z.boolean().optional(),
  banner: media(true),
  brandColor: color,
  accentColor: color,
  accentButtonColor: color,
  applyAccentColorToDataroomView: z.boolean().optional(),
  welcomeMessage: textField(2000),
  ctaLabel: textField(80),
  ctaUrl: textField(2048),
  privacyPolicyUrl: textField(2048),
  customLinkPreviewEnabled: z.boolean().optional(),
  linkPreviewTitle: textField(200),
  linkPreviewDescription: textField(500),
  linkPreviewImage: media(),
  linkPreviewFavicon: media(),
  cardLayout: DataroomCardLayoutSchema.optional(),
  showFolderTree: z.boolean().optional(),
  viewerLayoutPreset: DataroomViewerLayoutPresetSchema.optional(),
  viewerHeaderStyle: DataroomViewerHeaderStyleSchema.optional(),
  hideFolderIconsInMain: z.boolean().optional(),
});

export async function prepareBrandWrite({
  body,
  teamId,
  plan,
  nameRequired,
}: {
  body: unknown;
  teamId: string;
  plan: string | null | undefined;
  nameRequired?: boolean;
}) {
  const parsed = brandingSchema.safeParse(body);
  if (!parsed.success) {
    return {
      ok: false as const,
      status: 400,
      message: "Invalid brand settings",
      errors: parsed.error.flatten().fieldErrors,
    };
  }
  if (nameRequired && parsed.data.name === undefined) {
    return {
      ok: false as const,
      status: 400,
      message: "A name is required",
      errors: { name: ["Enter a brand name."] },
    };
  }
  const {
    welcomeMessage,
    ctaLabel,
    ctaUrl,
    privacyPolicyUrl,
    customLinkPreviewEnabled,
    linkPreviewTitle,
    linkPreviewDescription,
    linkPreviewImage,
    linkPreviewFavicon,
    cardLayout,
    showFolderTree,
    viewerLayoutPreset,
    viewerHeaderStyle,
    hideFolderIconsInMain,
    ...base
  } = parsed.data;

  const allowMessaging = teamPlanAllowsCustomWelcomeAndCta(plan);
  const allowLayout = teamPlanAllowsLayoutCustomization(plan);
  const allowPrivacy =
    privacyPolicyUrl !== undefined &&
    (await getFeatureFlags({ teamId })).customPrivacyUrl;
  let resolvedCta = ctaUrl;
  if (allowMessaging && ctaUrl) {
    const checked = await validateRedirectUrl(ctaUrl, teamId);
    if (!checked.valid)
      return {
        ok: false as const,
        status: 400,
        message: checked.message,
        errors: { ctaUrl: [checked.message] },
      };
    resolvedCta = checked.url || null;
  }
  let resolvedPrivacy = privacyPolicyUrl;
  if (allowPrivacy && privacyPolicyUrl) {
    const checked = await validateRedirectUrl(privacyPolicyUrl, teamId);
    if (!checked.valid)
      return {
        ok: false as const,
        status: 400,
        message: checked.message,
        errors: { privacyPolicyUrl: [checked.message] },
      };
    resolvedPrivacy = checked.url || null;
  }
  return {
    ok: true as const,
    data: {
      ...base,
      ...(allowMessaging
        ? {
            welcomeMessage,
            ctaLabel,
            ctaUrl: resolvedCta,
            customLinkPreviewEnabled,
            linkPreviewTitle,
            linkPreviewDescription,
            linkPreviewImage,
            linkPreviewFavicon,
          }
        : {}),
      ...(allowPrivacy ? { privacyPolicyUrl: resolvedPrivacy } : {}),
      ...(allowLayout
        ? {
            cardLayout,
            showFolderTree,
            viewerLayoutPreset,
            viewerHeaderStyle,
            hideFolderIconsInMain,
          }
        : {}),
    },
  };
}
