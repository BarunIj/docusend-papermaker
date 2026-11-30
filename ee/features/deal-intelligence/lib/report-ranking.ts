import {
  type EvidenceInsight,
  rankEvidenceInsights,
} from "../insights/reports";

/** Rank short, generated signal descriptors. Source text and personally identifying data stay local. */
export async function rankReportInsights(
  insights: EvidenceInsight[],
  enabled: boolean,
) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!enabled || !apiKey || insights.length < 2)
    return { insights, source: "deterministic" as const };

  const candidates = insights.map((insight, index) => ({
    id: `signal-${index}`,
    title: insight.title,
    text: `${insight.evidenceEventIds.length} evidence references; ${insight.suggestedAction ? "has" : "no"} deterministic follow-up suggestion.`,
    evidenceEventIds: [],
  }));
  const ranked = await rankEvidenceInsights({
    insights: candidates,
    externalAIEnabled: true,
    async generate({ system, prompt, maxOutputTokens }) {
      const [{ generateText }, { createOpenAI }] = await Promise.all([
        import("ai"),
        import("@ai-sdk/openai"),
      ]);
      const { text } = await generateText({
        model: createOpenAI({ apiKey })(
          process.env.DEAL_INTELLIGENCE_AI_MODEL ?? "gpt-4.1-mini",
        ),
        system,
        prompt,
        maxOutputTokens,
        abortSignal: AbortSignal.timeout(8_000),
        maxRetries: 0,
      });
      return text;
    },
  });
  const byId = new Map(
    candidates.map((candidate, index) => [candidate.id, insights[index]]),
  );
  return {
    insights: ranked.insights.flatMap(
      (candidate) => byId.get(candidate.id) ?? [],
    ),
    source: ranked.source,
  };
}
