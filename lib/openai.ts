import OpenAI from "openai";

let client: OpenAI | undefined;

/** Build and non-AI routes do not require provider credentials. */
export function getOpenAI(): OpenAI {
  if (!client) {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) throw new Error("OpenAI is not configured");
    client = new OpenAI({ apiKey });
  }
  return client;
}
