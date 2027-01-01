import { BlockList, isIP } from "node:net";
import { z } from "zod";

import prisma from "@/lib/prisma";
import { isEmailMatched } from "@/lib/utils/email-domain";
import { sealed } from "@/lib/workspace-operations/proof";

const ranges = z
  .array(
    z
      .object({
        cidr: z.string().max(64),
        asn: z.number().int().min(1).max(4294967295),
        confidence: z.number().min(0).max(1),
        vpn: z.boolean(),
      })
      .strict(),
  )
  .max(2048);

export function networkEnabled(teamId: string) {
  return (
    !!teamId &&
    !!process.env.GHOST_ALERT_NETWORK_TEAMS?.split(",").some(
      (v) => v.trim() === teamId,
    )
  );
}

// Only server-configured ranges can attest to a network. The most specific
// match wins, and an ambiguous configuration cannot establish confidence.
function classify(address: string) {
  const family = isIP(address);
  if (!family) return;
  const type = family === 4 ? "ipv4" : "ipv6";
  const configured = ranges.parse(
    JSON.parse(process.env.GHOST_ALERT_ASN_RANGES ?? "[]"),
  );
  let best: (typeof configured)[number] | undefined;
  let prefix = -1;
  for (const rule of configured) {
    const [network, bits, ...extra] = rule.cidr.split("/");
    if (
      extra.length ||
      !isIP(network) ||
      !/^\d{1,3}$/.test(bits) ||
      +bits > (isIP(network) === 4 ? 32 : 128)
    )
      return;
    if (isIP(network) !== family || +bits < prefix) continue;
    const list = new BlockList();
    list.addSubnet(network, +bits, type);
    if (!list.check(address, type)) continue;
    best = prefix === +bits ? undefined : rule;
    prefix = +bits;
  }
  return best;
}

export async function captureNetworkEvidence(
  scope: { viewId: string; teamId: string; dataroomId: string; linkId: string },
  address: string | null,
  agent: string,
  headers: Headers,
) {
  if (
    !networkEnabled(scope.teamId) ||
    !address ||
    !agent.trim() ||
    agent.length > 1024 ||
    ["dnt", "sec-gpc"].some((k) =>
      headers
        .get(k)
        ?.split(",")
        .some((value) => value.trim() === "1"),
    )
  )
    return;
  try {
    const rule = classify(address);
    if (!rule) return;
    const view = await prisma.view.findFirst({
      where: {
        id: scope.viewId,
        teamId: scope.teamId,
        dataroomId: scope.dataroomId,
        linkId: scope.linkId,
        viewType: "DATAROOM_VIEW",
        verified: true,
        isArchived: false,
        viewer: { teamId: scope.teamId, verified: true },
        link: {
          teamId: scope.teamId,
          dataroomId: scope.dataroomId,
          linkType: "DATAROOM_LINK",
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
          audienceType: "GENERAL",
          groupId: null,
          permissionGroupId: null,
          isArchived: false,
          deletedAt: null,
        },
      },
      select: {
        viewedAt: true,
        viewer: { select: { email: true, notificationPreferences: true } },
        link: { select: { allowList: true, denyList: true } },
      },
    });
    const preferences = view?.viewer?.notificationPreferences as {
      dataroom?: Record<string, { enabled?: boolean }>;
    } | null;
    const email = view?.viewer?.email;
    if (
      !view ||
      !email ||
      preferences?.dataroom?.[scope.dataroomId]?.enabled === false ||
      view.link.denyList.some((entry) => isEmailMatched(email, entry)) ||
      (view.link.allowList.length &&
        !view.link.allowList.some((entry) => isEmailMatched(email, entry)))
    )
      return;
    const expiresAt = new Date(+view.viewedAt + 86400000);
    if (+expiresAt <= Date.now()) return;
    const tag = (field: string, value: string) =>
      sealed("ghost-network-" + field, {
        teamId: scope.teamId,
        dataroomId: scope.dataroomId,
        linkId: scope.linkId,
        value,
      }).auditChecksum;
    const data = sealed("ghost-network", {
      ...scope,
      expiresAt,
      confidence: rule.confidence,
      vpn: rule.vpn,
      addressTag: tag(
        "address",
        isIP(address) === 6
          ? new URL("https://[" + address + "]/").hostname
          : address,
      ),
      agentTag: tag("agent", agent.trim().toLowerCase()),
      networkTag: tag("asn", String(rule.asn)),
    });
    await prisma.ghostNetworkEvidence.createMany({
      data: [data],
      skipDuplicates: true,
    });
  } catch {
    // An enrichment outage must neither block a document view nor qualify it.
    console.warn("Buyer network evidence unavailable");
  }
}
