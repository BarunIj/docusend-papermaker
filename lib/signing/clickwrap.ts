import { createHash } from "node:crypto";
import { z } from "zod";

export type ClickwrapTerms = { id: string; name: string; content: string };

const acceptanceSchema = z.object({
  agreed: z.literal(true),
  terms: z.object({
    id: z.string().max(128),
    name: z.string().max(150),
    content: z.string().max(3000),
  }),
  email: z
    .string()
    .trim()
    .email()
    .max(254)
    .transform((value) => value.toLowerCase()),
  name: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[^\r\n\t]+$/),
});

export function getClickwrapRevision(terms: ClickwrapTerms): string {
  return createHash("sha256")
    .update(JSON.stringify([terms.id, terms.name, terms.content]), "utf8")
    .digest("hex");
}

export function validateClickwrapAcceptance(
  terms: ClickwrapTerms,
  input: unknown,
) {
  const parsed = acceptanceSchema.safeParse(input);
  if (!parsed.success) {
    return {
      error: "Enter your full name and email and agree to the NDA.",
    } as const;
  }

  const { terms: submitted, name, email } = parsed.data;
  if (
    terms.id !== submitted.id ||
    terms.name !== submitted.name ||
    terms.content !== submitted.content
  ) {
    return {
      error:
        "The NDA has changed. Reload the page to review the current terms.",
    } as const;
  }

  return { name, email } as const;
}
