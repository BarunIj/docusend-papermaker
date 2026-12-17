import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";

test("ClickHouse de-duplicates retries, counts overlapping intervals once and excludes other rooms and visits", () => {
  const schema = readFileSync(
    "lib/tinybird/datasources/buyer_reading_events.datasource",
    "utf8",
  );
  const columns = schema
    .split("SCHEMA >")[1]
    .split("ENGINE ")[0]
    .replace(/`json:[^`]*`/g, "");
  const sql = readFileSync(
    "lib/tinybird/endpoints/get_buyer_reading_pages.pipe",
    "utf8",
  );
  // Compile only the three SQL nodes and bind the four Tinybird parameters.
  const nodes = sql
    .split(/^NODE /m)
    .slice(1)
    .map((raw) => {
      const [name, body] = raw.split(/\s+SQL >/);
      return [
        name,
        body
          .replace(/^\s*%/, "")
          .split("TYPE ENDPOINT")[0]
          .replace(/{{ String\(dataroomId,[^}]+}}/g, "'room'")
          .replace(/{{ String\(viewIds,[^}]+}}/g, "'view'")
          .replace(/{{ Int64\(since,[^}]+}}/g, "100000")
          .replace(/{{ Int64\(until,[^}]+}}/g, "120000"),
      ];
    });
  const [last, select] = nodes.pop();
  assert.equal(last, "endpoint");
  const query = `CREATE TABLE buyer_reading_events__v1 (${columns}) ENGINE=Memory;
 INSERT INTO buyer_reading_events__v1 VALUES
 ('a','room','view','link','doc',1,1,100000,10000),
 ('retry','room','view','link','doc',1,1,100000,10000),
 ('b','room','view','link','doc',1,1,101000,10000),
 ('c','room','view','link','doc',1,2,113000,10000),
 ('d','other-room','view','link','doc',1,2,114000,15000),
 ('e','room','other-view','link','doc',1,2,114000,15000),
 ('f','room','view','link','doc',1,2,121000,15000);
 WITH ${nodes.map(([name, body]) => name + " AS (" + body + ")").join(",")} ${select};`;
  const result = execFileSync(
    "docker",
    [
      "run",
      "--rm",
      "-i",
      "--network",
      "none",
      "--memory",
      "1g",
      "--entrypoint",
      "clickhouse",
      "clickhouse/clickhouse-server:25.8",
      "local",
      "--path",
      "/tmp/check",
      "--multiquery",
    ],
    { input: query, encoding: "utf8", timeout: 90000 },
  );
  assert.deepEqual(result.trim().split("\n").sort(), [
    "view\tlink\tdoc\t1\t1\t11000\t100000\t101000",
    "view\tlink\tdoc\t1\t2\t10000\t113000\t113000",
  ]);
});
