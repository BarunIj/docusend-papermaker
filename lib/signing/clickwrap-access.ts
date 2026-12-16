import prisma from "@/lib/prisma";

import { getClickwrapRevision } from "./clickwrap";

export async function hasCurrentClickwrapAcceptance(
  link: {
    id: string;
    teamId: string | null;
    enableAgreement: boolean | null;
    agreement: {
      id: string;
      name: string;
      content: string;
      teamId: string;
      signingProvider: string;
      deletedAt: Date | null;
    } | null;
  },
  viewId: string,
): Promise<boolean> {
  const { agreement } = link;
  if (!link.enableAgreement) return true;
  if (!agreement) return false;
  if (agreement.signingProvider !== "CLICKWRAP") return true;
  if (agreement.deletedAt || agreement.teamId !== link.teamId) return false;

  const receipt = await prisma.agreementResponse.findFirst({
    where: {
      viewId,
      linkId: link.id,
      agreementId: agreement.id,
      signingStatus: "COMPLETED",
      clickwrapRevision: getClickwrapRevision(agreement),
      clickwrapCertificate: { not: null },
      view: { linkId: link.id },
    },
    select: { id: true },
  });
  return receipt !== null;
}

export async function checkLinkClickwrapAccess(
  linkId: string,
  viewId: string,
): Promise<boolean> {
  // Verify the actual visit on every session resume. A cached cookie must
  // stop working when the visit or its link has been revoked.
  const view = await prisma.view.findFirst({
    where: {
      id: viewId,
      linkId,
      isArchived: false,
      link: {
        isArchived: false,
        deletedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
    },
    select: {
      link: {
        select: {
          id: true,
          teamId: true,
          enableAgreement: true,
          agreement: {
            select: {
              id: true,
              name: true,
              content: true,
              teamId: true,
              signingProvider: true,
              deletedAt: true,
            },
          },
        },
      },
    },
  });
  return (
    view !== null && (await hasCurrentClickwrapAcceptance(view.link, viewId))
  );
}
