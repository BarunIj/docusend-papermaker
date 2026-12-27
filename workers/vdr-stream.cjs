// Run behind a same-origin reverse proxy. Only invalidations cross this channel.
// The browser refetches via the authenticated snapshot endpoint.
const http = require("node:http");
const { Client } = require("pg");
const { WebSocketServer, WebSocket } = require("ws");
const { verifyVdrChecksum } = require("../lib/multi-tier-vdr/crypto");
const { resolveSigningSecret } = require("../lib/api/v2/docusend-env");

async function start(port = Number(process.env.VDR_STREAM_PORT || 3103)) {
  const secret = resolveSigningSecret(["VDR_AUDIT_HMAC_SECRET"]);
  const origin = new URL(process.env.NEXTAUTH_URL).origin;
  const connectionString = process.env.POSTGRES_PRISMA_URL_NON_POOLING;
  if (!connectionString)
    throw Error("A direct PostgreSQL connection is required");
  const listen = new Client({
    connectionString,
    connectionTimeoutMillis: 1500,
    query_timeout: 5000,
  });
  const server = http.createServer((req, res) => {
    if (req.url !== "/healthz" || req.method !== "GET")
      return res.writeHead(404).end();
    listen.query("SELECT 1").then(
      () => res.writeHead(204).end(),
      () => res.writeHead(503).end(),
    );
  });
  const wss = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: 2048,
  });
  const sessions = new Map();
  const used = new Map();
  const ranks = { ADMIN: 3, MANAGER: 2, MEMBER: 1 };
  const frame = (event) =>
    Buffer.from(JSON.stringify({ schemaVersion: 1, event }));
  let closing = false;
  async function close() {
    if (closing) return;
    closing = true;
    for (const ws of wss.clients) ws.terminate();
    wss.close();
    server.close();
    await listen.end();
  }
  listen.on("error", () => {
    console.error("VDR listener disconnected");
    void close();
  });
  await listen.connect();
  await listen.query("LISTEN docusend_vdr_v1");
  server.on("upgrade", (req, socket, head) => {
    if (
      req.headers.origin !== origin ||
      req.url !== "/_vdr/stream" ||
      wss.clients.size >= 1000
    ) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const timeout = setTimeout(() => ws.terminate(), 3000);
      ws.on("error", () => ws.terminate());
      ws.on("close", () => {
        clearTimeout(timeout);
        sessions.delete(ws);
      });
      let started = false;
      ws.on("message", async (raw, binary) => {
        try {
          if (started || !binary) return ws.close(1008);
          started = true;
          const [data, tag, ...rest] = raw.toString().split(".");
          if (
            rest.length ||
            !verifyVdrChecksum(["vdr-stream-v1", data], tag, secret)
          )
            return ws.close(1008);
          const ticket = JSON.parse(Buffer.from(data, "base64url").toString());
          const { teamId, userId, role, nonce, exp } = ticket;
          const now = Date.now();
          for (const [key, expires] of used)
            if (expires <= now) used.delete(key);
          if (
            !Number.isSafeInteger(exp) ||
            exp <= now ||
            exp > now + 60000 ||
            !Object.hasOwn(ranks, role) ||
            used.has(nonce) ||
            used.size >= 10000
          )
            return ws.close(1008);
          used.set(nonce, exp);
          const member = await listen.query(
            'SELECT 1 FROM "UserTeam" WHERE "teamId"=$1 AND "userId"=$2 AND role=$3 AND status=\'ACTIVE\' AND "blockedAt" IS NULL',
            [teamId, userId, role],
          );
          if (
            ws.readyState !== WebSocket.OPEN ||
            !member.rowCount ||
            exp <= Date.now()
          )
            return ws.close(1008);
          clearTimeout(timeout);
          sessions.set(ws, ticket);
          const expiry = setTimeout(() => ws.close(1008), exp - Date.now());
          ws.once("close", () => clearTimeout(expiry));
          ws.send(frame("ready"));
        } catch {
          ws.close(1008);
        }
      });
    });
  });
  listen.on("notification", async (evt) => {
    try {
      const { team, previous, current } = JSON.parse(evt.payload);
      const recipients = [...sessions].filter(([, s]) => s.teamId === team);
      if (!recipients.length) return;
      const { rows } = await listen.query(
        'SELECT "userId",role FROM "UserTeam" WHERE "teamId"=$1 AND "userId"=ANY($2::text[]) AND status=\'ACTIVE\' AND "blockedAt" IS NULL',
        [team, [...new Set(recipients.map(([, s]) => s.userId))]],
      );
      const members = new Map(rows.map((row) => [row.userId, row.role]));
      for (const [ws, session] of recipients) {
        if (
          members.get(session.userId) !== session.role ||
          session.exp <= Date.now() ||
          ws.bufferedAmount > 4096
        ) {
          ws.close(1008);
          continue;
        }
        const visible = [previous, current].some(
          (tier) => tier && ranks[session.role] >= Number(tier.slice(-1)),
        );
        if (visible && ws.readyState === WebSocket.OPEN)
          ws.send(frame("refresh"));
      }
    } catch {
      for (const ws of wss.clients) ws.close(1011);
    }
  });
  await new Promise((ok, fail) =>
    server.once("error", fail).listen(port, "127.0.0.1", ok),
  );
  return { port: server.address().port, close };
}
module.exports = { start };
if (require.main === module) {
  start()
    .then(({ close }) => {
      process.once("SIGTERM", close);
      process.once("SIGINT", close);
    })
    .catch(() => {
      console.error("VDR listener startup failed");
      process.exitCode = 1;
    });
}
