export type DiligenceTriage = {
  category: string;
  priority: "high" | "medium";
};

const topics = [
  {
    name: "Financial",
    terms:
      /\b(revenue|arr|ebitda|margin|tax|audit|cash flow|debt|cap table|valuation|income)\b/g,
  },
  {
    name: "Legal & compliance",
    terms:
      /\b(contract|agreement|litigation|lawsuit|compliance|regulatory|liability|license|indemnity|consent)\b/g,
  },
  {
    name: "Security & privacy",
    terms:
      /\b(security|privacy|breach|encryption|soc 2|gdpr|incident|vulnerability|access control)\b/g,
  },
  {
    name: "Commercial",
    terms:
      /\b(customer|pipeline|churn|renewal|sales|retention|pricing|market|competition)\b/g,
  },
  {
    name: "Operations & people",
    terms:
      /\b(employee|headcount|payroll|supplier|vendor|operations|insurance|benefits|staffing)\b/g,
  },
  {
    name: "Product & technology",
    terms:
      /\b(product|technology|architecture|roadmap|infrastructure|software|platform|integration)\b/g,
  },
];

export function triageDiligenceQuestion(question: string): DiligenceTriage {
  const text = question.toLowerCase().slice(0, 4_000);
  let category = "General diligence";
  let best = 0;
  for (const { name, terms } of topics) {
    const score = new Set(text.match(terms)).size;
    if (score > best) {
      category = name;
      best = score;
    }
  }

  const urgent =
    /\b(urgent|asap|red flag|deal breaker|closing condition|before closing|by tomorrow)\b/.test(
      text,
    );
  return { category, priority: urgent ? "high" : "medium" };
}
