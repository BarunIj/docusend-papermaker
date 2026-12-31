// Only references and acknowledgements cross this channel. The workspace
// handler reads the verified source data directly, with normal rate limits.
const { once, on } = require("node:events");
const { join } = require("node:path");
const grpc = require("@grpc/grpc-js");
const loader = require("@grpc/proto-loader");
const {
  POST,
} = require("../app/api/v2/docusend_papermaker/tracked-page-by-page-investor-analytics/route");
const { Reading } = grpc.loadPackageDefinition(
  loader.loadSync(join(__dirname, "investor-reports.proto")),
).signet.r35.reading.v1;
const eventType = "com.signet.r35.tracked_page_by_page_investor_analytics.v1";
const valid = /^[a-zA-Z0-9._:-]{1,128}$/;

async function refresh(call) {
  const stop = new AbortController();
  call.once("cancelled", () => stop.abort());
  call.once("error", () => stop.abort());
  // Never retain a second report while the consumer is blocked.
  async function send(reply) {
    if (call.cancelled || stop.signal.aborted) throw Error("Closed");
    if (!call.write({ schemaVersion: 1, ...reply }))
      await once(call, "drain", { signal: stop.signal });
  }
  try {
    const teams = call.metadata.get("workspace");
    const auth = call.metadata.get("authorization");
    if (
      teams.length !== 1 ||
      !valid.test(teams[0]) ||
      auth.length !== 1 ||
      !/^Bearer [^\s,]{1,1024}$/.test(auth[0])
    ) {
      call.emit("error", {
        code: grpc.status.UNAUTHENTICATED,
        details: "Workspace and bearer token required",
      });
      return;
    }
    const url =
      "http://localhost/api/v2/docusend_papermaker/tracked-page-by-page-investor-analytics?teamId=" +
      encodeURIComponent(teams[0]);
    // Consume only the readable half. The response stays writable after client half-close.
    for await (const [request] of on(call, "data", {
      close: ["end"],
      signal: stop.signal,
      highWaterMark: 1,
      lowWaterMark: 1,
    })) {
      const { key = "", schemaVersion, attachmentId = "" } = request;
      if (
        schemaVersion !== 1 ||
        key.length < 8 ||
        !valid.test(key) ||
        !valid.test(attachmentId)
      ) {
        await send({
          key: valid.test(key) ? key : "",
          phase: "REJECTED",
          status: 400,
          errorCode: "INVALID_REQUEST",
        });
        continue;
      }
      await send({ key, phase: "PROCESSING" });
      const response = await POST(
        new Request(url, {
          method: "POST",
          headers: {
            authorization: auth[0],
            "content-type": "application/json",
            "idempotency-key": key,
          },
          body: JSON.stringify({ schemaVersion, attachmentId }),
          signal: stop.signal,
        }),
      );
      const data = await response.json();
      if (!response.ok) {
        await send({
          key,
          phase: "REJECTED",
          status: response.status,
          errorCode: data.error.code,
          retryable: data.error.retryable,
        });
        continue;
      }
      await send({
        key,
        phase: "COMMITTED",
        status: response.status,
        reportId: data.target,
        revision: data.revision,
        replayed: data.replayed,
        eventType,
      });
    }
    call.end();
  } catch {
    if (!call.cancelled && !stop.signal.aborted)
      call.emit("error", {
        code: grpc.status.UNAVAILABLE,
        details: "Retry with the original key",
      });
  }
}
async function start(port = Number(process.env.INVESTOR_REPORTS_PORT || 3102)) {
  const server = new grpc.Server({
    "grpc.max_receive_message_length": 1024,
    "grpc.max_send_message_length": 2048,
    "grpc.max_concurrent_streams": 32,
    "grpc.max_connection_age_ms": 120000,
    "grpc.max_connection_age_grace_ms": 5000,
  });
  server.addService(Reading.service, { refresh });
  const bound = await new Promise((resolve, reject) =>
    server.bindAsync(
      "127.0.0.1:" + port,
      grpc.ServerCredentials.createInsecure(),
      (err, value) => (err ? reject(err) : resolve(value)),
    ),
  );
  return { port: bound, close: () => server.forceShutdown() };
}
module.exports = { Reading, start };
if (require.main === module) {
  start()
    .then(({ close }) => {
      process.once("SIGTERM", close);
      process.once("SIGINT", close);
    })
    .catch(() => {
      console.error("Investor reports listener startup failed");
      process.exitCode = 1;
    });
}
