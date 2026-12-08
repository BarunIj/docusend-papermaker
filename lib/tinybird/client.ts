import { NoopTinybird, Tinybird } from "@chronark/zod-bird";

const token = process.env.TINYBIRD_TOKEN?.trim();

export const tinybird = token
  ? new Tinybird({ token, baseUrl: process.env.TINYBIRD_BASE_URL })
  : new NoopTinybird();
