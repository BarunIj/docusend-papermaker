import type { PagesRouterTeamContext } from "@/lib/api/auth/with-session-team";

import type { DealAction } from "./validation";

export interface DealIntelligenceHandlerDependencies {
  getDashboard: (teamId: string) => Promise<unknown>;
  performAction: (
    teamId: string,
    userId: string,
    action: Exclude<DealAction, { action: "generateReport" }>,
  ) => Promise<unknown>;
  generateReport: (
    teamId: string,
    action: Extract<DealAction, { action: "generateReport" }>,
  ) => Promise<unknown>;
  consumeRateLimit: (
    teamId: string,
    userId: string,
    operation: string,
    limit: number,
  ) => Promise<boolean>;
  assertJsonMutation: (req: PagesRouterTeamContext["req"]) => void;
  requireManager: (role: string) => void;
  parseAction: (
    body: unknown,
  ) =>
    | { success: true; data: DealAction }
    | { success: false; details: unknown };
  publicError: (error: unknown) => { status: number; message: string } | null;
  logUnexpectedError?: (details: {
    operation: string | undefined;
    code: string;
  }) => void;
}

/** Authentication stays in withTeamApi; this factory makes the real request flow testable. */
export function createDealIntelligenceHandler(
  dependencies: DealIntelligenceHandlerDependencies,
) {
  return async ({ req, res, teamId, userId, role }: PagesRouterTeamContext) => {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      if (
        !(await dependencies.consumeRateLimit(
          teamId,
          userId,
          "deal-intelligence-read",
          40,
        ))
      )
        return res
          .status(429)
          .json({ error: "Too many requests. Try again shortly." });
      if (req.method === "GET")
        return res.status(200).json(await dependencies.getDashboard(teamId));
      if (req.method !== "POST") {
        res.setHeader("Allow", "GET, POST");
        return res.status(405).json({ error: "Method not allowed" });
      }
      dependencies.assertJsonMutation(req);
      const parsed = dependencies.parseAction(req.body);
      if (!parsed.success)
        return res
          .status(400)
          .json({
            error: "Invalid intelligence request",
            details: parsed.details,
          });
      const action = parsed.data;
      if (action.action === "updateSettings") dependencies.requireManager(role);
      if (
        (action.action === "refresh" || action.action === "generateReport") &&
        !(await dependencies.consumeRateLimit(
          teamId,
          userId,
          `deal-intelligence-${action.action}`,
          6,
        ))
      )
        return res
          .status(429)
          .json({
            error: "Intelligence refresh limit reached. Try again shortly.",
          });
      const result =
        action.action === "generateReport"
          ? await dependencies.generateReport(teamId, action)
          : await dependencies.performAction(teamId, userId, action);
      return res.status(200).json(result);
    } catch (error) {
      const publicError = dependencies.publicError(error);
      if (publicError)
        return res
          .status(publicError.status)
          .json({ error: publicError.message });
      dependencies.logUnexpectedError?.({
        operation: req.method,
        code: error instanceof Error ? error.name : "UnknownError",
      });
      return res
        .status(500)
        .json({ error: "Unable to complete the intelligence request" });
    }
  };
}
