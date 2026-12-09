import { stripeInstance } from "@/ee/stripe";
import { isOldAccount } from "@/ee/stripe/utils";

import { withTeamApi } from "@/lib/api/auth/with-session-team";
import prisma from "@/lib/prisma";

export default withTeamApi(
  async ({ req, res, teamId }) => {
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return res.status(405).end();
    }
    res.setHeader("Cache-Control", "private, no-store");
    const team = await prisma.team.findUnique({
      where: { id: teamId },
      select: { plan: true, stripeId: true },
    });
    if (!team) return res.status(404).json({ error: "Team not found" });
    if (!team.stripeId) return res.status(200).json({ invoices: [] });
    try {
      const { data } = await stripeInstance(
        isOldAccount(team.plan),
      ).invoices.list({ customer: team.stripeId, limit: 100 });
      const invoices = data.map((invoice) => ({
        id: invoice.id,
        number: invoice.number ?? null,
        status: invoice.status ?? null,
        amount: invoice.total,
        currency: invoice.currency,
        created: invoice.created,
        invoicePdf: invoice.invoice_pdf ?? null,
        hostedInvoiceUrl: invoice.hosted_invoice_url ?? null,
        periodStart: invoice.period_start,
        periodEnd: invoice.period_end,
        description:
          invoice.description ?? invoice.lines.data[0]?.description ?? "",
      }));
      return res.status(200).json({ invoices });
    } catch {
      return res.status(502).json({ error: "Unable to load invoices" });
    }
  },
  { requiredRoles: ["ADMIN", "MANAGER"] },
);
