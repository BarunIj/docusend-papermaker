// The two reports can use an on-host OpenAI-compatible R38 worker. A port,
// not a configurable hostname, keeps room metadata inside the host.
export async function localR38Json(
  instructions: string,
  input: unknown,
): Promise<unknown> {
  const port = process.env.LOCAL_R38_PORT;
  const model = process.env.LOCAL_R38_MODEL?.trim();
  if (!model || !port || !/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535)
    return null;
  const key = process.env.LOCAL_R38_API_KEY?.trim();
  try {
    const response = await fetch(
      "http://127.0.0.1:" + port + "/v1/chat/completions",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(key ? { Authorization: "Bearer " + key } : {}),
        },
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(4000),
        body: JSON.stringify({
          model,
          temperature: 0,
          response_format: { type: "json_object" },
          max_tokens: 1500,
          messages: [
            { role: "system", content: instructions },
            { role: "user", content: JSON.stringify(input) },
          ],
        }),
      },
    );
    if (!response.ok) return null;
    const result = await response.json();
    const content = result?.choices?.[0]?.message?.content;
    return typeof content === "string" ? JSON.parse(content) : null;
  } catch {
    // A local worker is optional. Always retain the deterministic report.
    return null;
  }
}
