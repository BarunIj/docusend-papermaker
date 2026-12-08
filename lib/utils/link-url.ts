import { marketingUrl } from "@/lib/site-url";

export function constructLinkUrl(link: {
  id: string;
  domainId?: string | null;
  domainSlug?: string | null;
  slug?: string | null;
}) {
  if (link.domainId && link.domainSlug && link.slug) {
    return `https://${link.domainSlug}/${link.slug}`;
  }

  return `${marketingUrl}/view/${link.id}`;
}
