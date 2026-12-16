import { z } from "zod";

import { localR38Json } from "@/lib/local-r38";

import { type BuyerDocumentVersion, expectedReadingSeconds } from "./scoring";

const prediction = z
  .object({
    seconds: z.array(z.number().finite().min(8).max(150)).max(20),
  })
  .strict();

// Send only distinct density bands. The worker never sees text, document
// identifiers, individual activity, buyer information or cohort sizes.
export async function estimateReadingTimes(
  versions: BuyerDocumentVersion[],
): Promise<ReadonlyMap<number, number> | undefined> {
  if (process.env.BUYER_ENGAGEMENT_R38_ENABLED !== "true") return;
  const counts = new Set<number>();
  for (const version of versions) {
    for (const count of version.wordCounts.values())
      if (count > 0) counts.add(count);
  }
  if (!counts.size) return;
  const band = (words: number) => Math.min(500, Math.ceil(words / 25) * 25);
  const bands = [...new Set([...counts].map(band))].sort((a, b) => a - b);
  const output = await localR38Json(
    'Estimate typical active reading time for financial PDF pages. Use each word count in ascending order. Allow for scanning headings and a reading pace close to 220 words per minute. Return monotonic estimates in seconds between 8 and 150 as {"seconds":[...]} with one value per count.',
    { wordCounts: bands },
  );
  const parsed = prediction.safeParse(output);
  if (!parsed.success || parsed.data.seconds.length !== bands.length) return;
  const estimates = new Map<number, number>();
  let previous = 0;
  for (const [i, seconds] of parsed.data.seconds.entries()) {
    const baseline = expectedReadingSeconds(bands[i]);
    if (
      seconds < previous ||
      seconds < baseline * 0.75 ||
      seconds > baseline * 1.25
    )
      return;
    previous = seconds;
    estimates.set(bands[i], seconds / baseline);
  }
  // Apply the bounded adjustment to the exact density, including very
  // short pages, rather than charging for the entire 25-word band.
  return new Map(
    [...counts].map((count) => [
      count,
      Math.min(
        150,
        Math.max(
          8,
          expectedReadingSeconds(count) * (estimates.get(band(count)) ?? 1),
        ),
      ),
    ]),
  );
}
