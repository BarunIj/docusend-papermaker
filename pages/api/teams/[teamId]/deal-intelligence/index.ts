import type { NextApiRequest, NextApiResponse } from "next";

import { createDealIntelligenceHandler } from "@/ee/features/deal-intelligence/lib/api-handler";
import {
  IntelligenceRequestError,
  generateIntelligenceReport,
  getIntelligenceDashboard,
  performDealAction,
} from "@/ee/features/deal-intelligence/lib/server";
import { dealActionSchema } from "@/ee/features/deal-intelligence/lib/validation";
import {
  IntelligenceError,
  assertJsonMutation,
  consumeIntelligenceRateLimit,
  requireManager,
} from "@/ee/features/intelligence/security";

import { withTeamApi } from "@/lib/api/auth/with-session-team";

const handler = withTeamApi(
  createDealIntelligenceHandler({
    getDashboard: getIntelligenceDashboard,
    performAction: performDealAction,
    generateReport: generateIntelligenceReport,
    consumeRateLimit: consumeIntelligenceRateLimit,
    assertJsonMutation,
    requireManager,
    parseAction(body) {
      const result = dealActionSchema.safeParse(body);
      return result.success
        ? result
        : { success: false, details: result.error.flatten() };
    },
    publicError(error) {
      return error instanceof IntelligenceError ||
        error instanceof IntelligenceRequestError
        ? { status: error.status, message: error.message }
        : null;
    },
    logUnexpectedError(details) {
      // Error messages can contain private identities, provider credentials or document metadata.
      console.error("Deal intelligence request failed", details);
    },
  }),
  { requiredPermissions: ["analytics.team"] },
);

export default async function dealIntelligence(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  return handler(req, res);
}

export const config = { api: { bodyParser: { sizeLimit: "128kb" } } };
